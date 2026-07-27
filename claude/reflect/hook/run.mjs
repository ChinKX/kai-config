#!/usr/bin/env node
// hook/run.mjs — detached SessionEnd dispatcher.
// Parses the transcript, runs the significance gate, and (on pass) invokes the
// distiller and applies its proposals through the safety filter. Always
// side-effect-only from the hook's perspective: fire-and-forget, no stdout.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn, execFileSync } from 'node:child_process';

import { parseTranscript } from '../lib/transcript.mjs';
import { decide } from './gate-cli.mjs';
import { slugify, listTopicFiles } from '../lib/paths.mjs';
import { loadConfig } from '../lib/filter.mjs';
import { processProposals } from '../distiller/distill.mjs';
import { appendLedger, logLine } from '../lib/queue.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DISTILLER_TIMEOUT_MS = 120_000;

/**
 * Every tool the distiller must not have. It is a pure text->JSON transform:
 * the transcript arrives on stdin, so it needs no tool at all.
 *
 * This is a DENYLIST because `--allowedTools` on this CLI is a pre-approval
 * list, not an exclusive one — verified: `--allowedTools Read` still leaves
 * Bash/Edit/Write available, and `--permission-mode dontAsk` does not change
 * that. So the denylist is the only lever, and it must be exhaustive.
 *
 * The consequence is that this list is enumeration-dependent, and that is NOT
 * a sound control: a tool added by a future release is ALLOWED by default
 * until it is added here. This is demonstrated, not theoretical — the first
 * version of this list was built from a model's own account of its tools and
 * missed PowerShell, Artifact, SendUserFile and nine others, and the distiller
 * reached straight for PowerShell when Bash was denied.
 *
 * Treat this as a stopgap. The fix is to call the Messages API with no tools
 * defined, so the surface is empty by construction rather than by enumeration.
 *
 * Names are validated by the CLI, which warns "matches no known tool" on
 * stderr for a stale entry; we capture stderr, so that surfaces in reflect.log.
 */
export const DISTILLER_DENIED_TOOLS = [
  // execution and file mutation
  'Bash', 'PowerShell', 'BashOutput', 'KillShell', 'Edit', 'Write', 'NotebookEdit',
  // reads — the transcript is on stdin; nothing else should be reachable
  'Read', 'Glob', 'Grep',
  // network egress
  'WebFetch', 'WebSearch',
  // publishing and outbound delivery — Artifact hosts a public page
  'Artifact', 'SendUserFile', 'SendUserMessage', 'SendMessage',
  'PushNotification', 'RemoteTrigger', 'ShareOnboardingGuide', 'DesignSync',
  // delegation: a subagent would not inherit these restrictions
  'Agent', 'Task', 'Workflow', 'Skill', 'ToolSearch',
  // MCP surface, in case a resource read is reachable despite --strict-mcp-config
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'ReadMcpResourceDirTool',
  // scheduling: must not be able to arrange future work
  'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'Monitor',
  // task and worktree state
  'TaskCreate', 'TaskGet', 'TaskList', 'TaskOutput', 'TaskStop', 'TaskUpdate',
  'TodoWrite', 'EnterWorktree', 'ExitWorktree', 'ReportFindings',
  // session control
  'EndConversation', 'EnterPlanMode', 'ExitPlanMode',
].join(',');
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
  let list;
  try {
    list = JSON.parse(readFileSync(join(CONFIG_DIR, 'repo-killlist.json'), 'utf8'));
  } catch {
    return { killed: true, reason: 'killlist-unreadable' };
  }
  if (!Array.isArray(list)) return { killed: true, reason: 'killlist-unreadable' };
  if (list.includes(gitRoot)) return { killed: true, reason: 'repo-killed' };
  return { killed: false };
}

function readTopicText(memoryDir) {
  return listTopicFiles(memoryDir, { includeIndex: true })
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
        '--disallowedTools', DISTILLER_DENIED_TOOLS,
        // No MCP servers: --strict-mcp-config limits them to those passed via
        // --mcp-config, and we pass none. Without this, every MCP tool the
        // operator has connected would be reachable and un-enumerable above.
        '--strict-mcp-config',
      ], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_REFLECT: '1' } });
    } catch (err) {
      resolve({ ok: false, status: 'error', error: String(err) });
      return;
    }

    let out = '';
    let err = '';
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
    // stderr MUST be drained: an undrained pipe fills at ~64KB and blocks the
    // child until the timeout kills it. Capped, and kept for the failure log —
    // this runs detached, so an unreproducible failure is all we ever get.
    child.stderr.on('data', (d) => { if (err.length < 4096) err += d.toString(); });
    child.on('error', (e) => finish({ ok: false, status: 'error', error: String(e) }));
    child.on('close', (code) => {
      if (code !== 0) { finish({ ok: false, status: 'error', error: `exit ${code}: ${err.slice(0, 500)}` }); return; }
      finish({ ok: true, out });
    });

    // If the child dies before reading its input, this write raises EPIPE; an
    // unhandled stream error would kill the dispatcher before it can log.
    child.stdin.on('error', (e) => finish({ ok: false, status: 'error', error: String(e) }));
    child.stdin.write(`${promptText}\n\n${topicText}\n\n${transcriptText}`);
    child.stdin.end();
  });
}

// --- main --------------------------------------------------------------------

async function main() {
  const { cwd, transcript, reason } = parseArgs(process.argv.slice(2));

  // Resolve the real git root. If cwd isn't a git repo, there is no repo to
  // associate work with — bail silently, before any reflection happens.
  let gitRoot;
  try {
    gitRoot = gitRootOf(cwd);
  } catch {
    return;
  }

  // REFLECT_MEMORY_DIR may only redirect WHERE state is written, never
  // whether the kill check below runs.
  const memoryDir = process.env.REFLECT_MEMORY_DIR
    || join(homedir(), '.claude', 'projects', slugify(gitRoot), 'memory');

  // C1: per-repo kill switch, fail-closed and unconditional. Checked BEFORE
  // the transcript is read or the gate/distiller runs any cost, so a killed
  // repo never pays for either.
  const kill = isRepoKilled(gitRoot);
  if (kill.killed) {
    logLine(memoryDir, { event: 'skip', reason: kill.reason });
    return;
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
  // Cap the memory store too, not just the transcript — a large store would
  // otherwise blow the prompt budget the transcript cap is there to protect.
  const topicText = capTranscript(readTopicText(memoryDir), 60000);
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
