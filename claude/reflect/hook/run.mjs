#!/usr/bin/env node
// hook/run.mjs — detached SessionEnd dispatcher.
// Parses the transcript, runs the significance gate, and (on pass) invokes the
// distiller and applies its proposals through the safety filter. Always
// side-effect-only from the hook's perspective: fire-and-forget, no stdout.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

import { parseTranscript } from '../lib/transcript.mjs';
import { decide } from './gate-cli.mjs';
import { slugify } from '../lib/paths.mjs';
import { loadConfig } from '../lib/filter.mjs';
import { processProposals } from '../distiller/distill.mjs';
import { appendLedger, logLine } from '../lib/queue.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DISTILLER_TIMEOUT_MS = 120_000;
const CONFIG_DIR = process.env.REFLECT_CONFIG_DIR || join(homedir(), '.claude', 'reflect', 'config');

// --- pure helpers (unit-tested) ---------------------------------------------

/**
 * Cap transcript text to keep the distiller prompt under ~60k tokens. The
 * largest real transcript observed is 21.5 MB, so this must actually shrink
 * huge inputs, not just guard the common case.
 */
export function capTranscript(text, maxChars = 240000) {
  if (text.length <= maxChars) return text;
  const half = Math.floor(maxChars / 2);
  const head = text.slice(0, half);
  const tail = text.slice(text.length - half);
  return `${head}\n…\n${tail}`;
}

/**
 * Extract the first top-level JSON array from arbitrary model output
 * (which may include leading/trailing prose). Returns null on any failure:
 * no array found, unbalanced brackets, or the parsed JSON isn't an array.
 */
export function parseModelJson(raw) {
  if (typeof raw !== 'string') return null;
  const start = raw.indexOf('[');
  if (start === -1) return null;

  let depth = 0;
  let inStr = false;
  let esc = false;
  let end = -1;
  for (let i = start; i < raw.length; i++) {
    const c = raw[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '[') depth++;
    else if (c === ']') {
      depth--;
      if (depth === 0) { end = i; break; }
    }
  }
  if (end === -1) return null;

  let parsed;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  return Array.isArray(parsed) ? parsed : null;
}

// --- small internals ---------------------------------------------------------

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--cwd') out.cwd = argv[++i];
    else if (argv[i] === '--transcript') out.transcript = argv[++i];
    else if (argv[i] === '--reason') out.reason = argv[++i];
  }
  return out;
}

function gitRootOf(cwd) {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
}

/**
 * Fail-closed per-repo kill switch (spec §C1). Reads the seeded killlist
 * from CONFIG_DIR. Any failure to read/parse it — missing file, bad JSON,
 * not an array — is treated as "killed" so a broken config can never
 * silently let a sensitive repo through.
 */
function isRepoKilled(gitRoot) {
  let raw;
  try {
    raw = readFileSync(join(CONFIG_DIR, 'repo-killlist.json'), 'utf8');
  } catch {
    return { killed: true, reason: 'killlist-unreadable' };
  }
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    return { killed: true, reason: 'killlist-unreadable' };
  }
  if (!Array.isArray(list)) return { killed: true, reason: 'killlist-unreadable' };
  if (list.includes(gitRoot)) return { killed: true, reason: 'repo-killed' };
  return { killed: false };
}

function listTopicFiles(memoryDir) {
  try {
    return readdirSync(memoryDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.md'))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function readTopicText(memoryDir) {
  return listTopicFiles(memoryDir)
    .map((f) => {
      try { return `--- ${f} ---\n${readFileSync(join(memoryDir, f), 'utf8')}`; } catch { return ''; }
    })
    .filter(Boolean)
    .join('\n\n');
}

function runDistiller({ promptText, topicText, transcriptText }) {
  return new Promise((resolve) => {
    let child;
    try {
      // verify in smoke test: a distiller tool-write is denied
      child = spawn('claude', [
        '-p', '--model', process.env.REFLECT_MODEL || 'sonnet',
        '--effort', process.env.REFLECT_EFFORT || 'high',
        '--disallowedTools', 'Write,Edit,MultiEdit,NotebookEdit,Bash',
      ], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_REFLECT: '1' } });
    } catch (err) {
      resolve({ ok: false, status: 'error', error: String(err) });
      return;
    }

    let out = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({ ok: false, status: 'timeout' });
    }, DISTILLER_TIMEOUT_MS);

    child.stdout.on('data', (d) => { out += d.toString(); });
    child.on('error', (err) => finish({ ok: false, status: 'error', error: String(err) }));
    child.on('close', (code) => {
      if (code !== 0) { finish({ ok: false, status: 'error', error: `exit ${code}` }); return; }
      finish({ ok: true, out });
    });

    child.stdin.write(`${promptText}\n\n${topicText}\n\n${transcriptText}`);
    child.stdin.end();
  });
}

// --- main --------------------------------------------------------------------

async function main() {
  const { cwd, transcript, reason } = parseArgs(process.argv.slice(2));

  // Resolve the real git root once. When it can't be resolved (cwd isn't a
  // git repo) and no explicit memory dir override is given, there is no git
  // repo to associate work with — bail silently, as before this change.
  let gitRoot = null;
  try { gitRoot = gitRootOf(cwd); } catch { gitRoot = null; }

  const memoryDir = process.env.REFLECT_MEMORY_DIR
    || (gitRoot ? join(homedir(), '.claude', 'projects', slugify(gitRoot), 'memory') : null);
  if (!memoryDir) return; // not a git repo — nowhere to log, nothing to do

  // C1: per-repo kill switch, fail-closed. Checked BEFORE the transcript is
  // read or the gate/distiller runs any cost, so a killed repo never pays
  // for either. Only checked when the git root could actually be resolved
  // (test harnesses may override memoryDir against a non-repo cwd).
  if (gitRoot) {
    const kill = isRepoKilled(gitRoot);
    if (kill.killed) {
      logLine(memoryDir, { event: 'skip', reason: kill.reason });
      return;
    }
  }

  let rawTranscript = '';
  try { rawTranscript = readFileSync(transcript, 'utf8'); } catch { rawTranscript = ''; }

  const parsed = parseTranscript(rawTranscript);
  const gateResult = decide({ env: process.env, parsed, reason });

  appendLedger(memoryDir, {
    event: 'session-end', reason, turnCount: parsed.turnCount, editCount: parsed.editCount,
  });
  logLine(memoryDir, { event: 'gate', run: gateResult.run, why: gateResult.why });

  if (process.env.REFLECT_DRY_RUN) return;

  if (!gateResult.run) return;

  const promptText = readFileSync(join(__dirname, '..', 'distiller', 'prompt.md'), 'utf8');
  const topicText = readTopicText(memoryDir);
  // I2: feed the distiller the filtered, already-parsed conversation rather
  // than the raw transcript JSONL, so sidechain records, non-message
  // records, and base64/tool-payload noise never reach the model (spec §9).
  const convo = parsed.messages.map((m) => `${m.role}: ${m.text}`).join('\n\n');
  const transcriptText = capTranscript(convo);

  const result = await runDistiller({ promptText, topicText, transcriptText });
  if (!result.ok) {
    logLine(memoryDir, { event: 'distiller', status: result.status });
    return;
  }

  const proposals = parseModelJson(result.out);
  if (proposals === null) {
    logLine(memoryDir, { event: 'distiller', status: 'malformed' });
    return;
  }

  // Fail closed: never process proposals without a loaded PII/topic filter.
  let cfg;
  try {
    cfg = loadConfig(CONFIG_DIR);
  } catch {
    logLine(memoryDir, { event: 'distiller', status: 'no-config' });
    return;
  }

  const { written, dropped } = processProposals(proposals, { memoryDir, cfg });
  logLine(memoryDir, { event: 'distiller', status: 'ok', written, dropped });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
