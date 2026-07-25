#!/usr/bin/env node
// hook/run.mjs — detached SessionEnd dispatcher.
// Parses the transcript, runs the significance gate, and (on pass) invokes the
// distiller and applies its proposals through the safety filter. Always
// side-effect-only from the hook's perspective: fire-and-forget, no stdout.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';

import { parseTranscript } from '../lib/transcript.mjs';
import { decide } from './gate-cli.mjs';
import { memoryDirFor } from '../lib/paths.mjs';
import { loadConfig } from '../lib/filter.mjs';
import { processProposals } from '../distiller/distill.mjs';
import { appendLedger, logLine } from '../lib/queue.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DISTILLER_TIMEOUT_MS = 120_000;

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
      child = spawn('claude', [
        '-p', '--model', process.env.REFLECT_MODEL || 'sonnet',
        '--effort', process.env.REFLECT_EFFORT || 'high',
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

  const gitMemoryDir = () => {
    try { return memoryDirFor(cwd); } catch { return null; }
  };
  const memoryDir = process.env.REFLECT_MEMORY_DIR || gitMemoryDir();
  if (!memoryDir) return; // not a git repo — nowhere to log, nothing to do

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
  const transcriptText = capTranscript(rawTranscript);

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
    cfg = loadConfig(join(homedir(), '.claude', 'reflect', 'config'));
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
