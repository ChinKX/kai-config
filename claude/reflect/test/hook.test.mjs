import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide } from '../hook/gate-cli.mjs';
import { capTranscript, parseModelJson, DISTILLER_DENIED_TOOLS } from '../hook/run.mjs';

const WORKTREE_ROOT = join(import.meta.dirname, '..', '..', '..');

test('recursion guard: CLAUDE_REFLECT set => skip', () => {
  assert.equal(decide({ env: { CLAUDE_REFLECT: '1' }, parsed: { turnCount: 9, editCount: 3, messages: [] }, reason: 'logout' }).run, false);
});
test('no guard + gate passes => run', () => {
  assert.equal(decide({ env: {}, parsed: { turnCount: 9, editCount: 3, messages: [] }, reason: 'logout' }).run, true);
});

// --- capTranscript -----------------------------------------------------------

test('capTranscript leaves short text unchanged', () => {
  const text = 'a short transcript';
  assert.equal(capTranscript(text, 240000), text);
});

test('capTranscript truncates long text with ellipsis and stays under the cap', () => {
  const max = 1000;
  const text = 'x'.repeat(5000);
  const out = capTranscript(text, max);
  assert.ok(out.length <= max + 10, `expected length <= ~${max}, got ${out.length}`);
  assert.match(out, /\n…\n/);
  assert.ok(out.startsWith('x'));
  assert.ok(out.endsWith('x'));
});

// --- parseModelJson ----------------------------------------------------------

test('parseModelJson parses a plain JSON array', () => {
  const raw = '[{"verdict":"ADD"}]';
  assert.deepEqual(parseModelJson(raw), [{ verdict: 'ADD' }]);
});

test('parseModelJson extracts an array embedded in prose', () => {
  const raw = 'Here is the result:\n[{"verdict":"NONE"}]\nThanks.';
  assert.deepEqual(parseModelJson(raw), [{ verdict: 'NONE' }]);
});

test('parseModelJson returns null for malformed input', () => {
  assert.equal(parseModelJson('not json at all, no brackets'), null);
});

test('parseModelJson returns null for non-array JSON', () => {
  assert.equal(parseModelJson('{"verdict":"ADD"}'), null);
});

// --- H2: distiller tool surface ----------------------------------------------
//
// --allowedTools on this CLI is a pre-approval list, not an exclusive one, so
// the denylist is the only lever and must stay exhaustive. These lock in the
// channels that matter; a tool added by a future release still needs adding.

test('distiller denies every write, read, egress, delegation and scheduling tool', () => {
  const denied = new Set(DISTILLER_DENIED_TOOLS.split(','));
  for (const t of [
    'Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit',  // execution + mutation
    'Read', 'Glob', 'Grep',                                 // reads
    'WebFetch', 'WebSearch',                                // network egress
    'Artifact', 'SendUserFile', 'SendUserMessage',           // publishing / delivery
    'Agent', 'Task', 'Workflow', 'Skill', 'ToolSearch',     // delegation
    'SendMessage', 'PushNotification', 'RemoteTrigger', 'ShareOnboardingGuide',
    'ReadMcpResourceTool',                                  // MCP reads
    'CronCreate', 'ScheduleWakeup',                          // future work
  ]) {
    assert.ok(denied.has(t), `${t} must be denied to the distiller`);
  }
});

test('distiller denylist carries no stale names the CLI would reject', () => {
  // MultiEdit and NotebookRead are no longer known tools; the CLI warns on
  // them, which would then be logged as distiller noise on every run.
  const denied = new Set(DISTILLER_DENIED_TOOLS.split(','));
  for (const stale of ['MultiEdit', 'NotebookRead', 'SlashCommand']) {
    assert.ok(!denied.has(stale), `${stale} is not a known tool — remove it`);
  }
});

// --- integration: run.mjs dispatcher recursion-guard placement ---------------
//
// Locks in the fix where CLAUDE_REFLECT is set only on the distiller child,
// never on run.mjs itself, so a real session-end invocation (without the
// env var) reaches the gate, and only a recursive invocation (with the env
// var, as the distiller's own SessionEnd would produce) is skipped.

function writeFixtureTranscript() {
  const records = [
    { type: 'user', message: { role: 'user', content: 'Please fix the bug in the login flow.' } },
    {
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Sure, I will look into it.' },
          { type: 'tool_use', name: 'Edit', input: {} },
        ],
      },
    },
    { type: 'user', message: { role: 'user', content: 'Also update the tests please.' } },
    { type: 'assistant', message: { role: 'assistant', content: 'Updated the tests accordingly.' } },
    { type: 'user', message: { role: 'user', content: 'Looks good, thanks.' } },
    { type: 'assistant', message: { role: 'assistant', content: "You're welcome!" } },
  ];
  const dir = mkdtempSync(join(tmpdir(), 'reflect-fixture-'));
  const path = join(dir, 'transcript.jsonl');
  writeFileSync(path, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
  return path;
}

function readGateLine(memoryDir) {
  const log = readFileSync(join(memoryDir, '.reflect', 'reflect.log'), 'utf8');
  const lines = log.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const gateLine = lines.find((l) => l.event === 'gate');
  assert.ok(gateLine, 'expected a gate log line');
  return gateLine;
}

test('dispatcher (no CLAUDE_REFLECT): real session-end reaches the gate => run:true', () => {
  const repo = mkdtempSync(join(tmpdir(), 'reflect-dispatch-repo-'));
  execFileSync('git', ['init'], { cwd: repo });
  const tempConfig = mkdtempSync(join(tmpdir(), 'reflect-config-'));
  writeFileSync(join(tempConfig, 'repo-killlist.json'), JSON.stringify([]));
  const fixturePath = writeFixtureTranscript();
  const tempMemDir = mkdtempSync(join(tmpdir(), 'reflect-memdir-'));
  const env = {
    ...process.env,
    REFLECT_DRY_RUN: '1',
    REFLECT_MEMORY_DIR: tempMemDir,
    REFLECT_CONFIG_DIR: tempConfig,
  };
  delete env.CLAUDE_REFLECT;

  execFileSync(
    'node',
    ['claude/reflect/hook/run.mjs', '--cwd', repo, '--transcript', fixturePath, '--reason', 'logout'],
    { env, cwd: WORKTREE_ROOT },
  );

  const gateLine = readGateLine(tempMemDir);
  assert.equal(gateLine.run, true);
});

test('dispatcher (CLAUDE_REFLECT=1): recursive distiller-owned invocation is skipped => run:false', () => {
  const repo = mkdtempSync(join(tmpdir(), 'reflect-dispatch-repo-'));
  execFileSync('git', ['init'], { cwd: repo });
  const tempConfig = mkdtempSync(join(tmpdir(), 'reflect-config-'));
  writeFileSync(join(tempConfig, 'repo-killlist.json'), JSON.stringify([]));
  const fixturePath = writeFixtureTranscript();
  const tempMemDir = mkdtempSync(join(tmpdir(), 'reflect-memdir-'));
  const env = {
    ...process.env,
    REFLECT_DRY_RUN: '1',
    REFLECT_MEMORY_DIR: tempMemDir,
    REFLECT_CONFIG_DIR: tempConfig,
    CLAUDE_REFLECT: '1',
  };

  execFileSync(
    'node',
    ['claude/reflect/hook/run.mjs', '--cwd', repo, '--transcript', fixturePath, '--reason', 'logout'],
    { env, cwd: WORKTREE_ROOT },
  );

  const gateLine = readGateLine(tempMemDir);
  assert.equal(gateLine.run, false);
});

// --- C1: per-repo kill switch, fail-closed -----------------------------------

function readLogLines(memoryDir) {
  let log;
  try { log = readFileSync(join(memoryDir, '.reflect', 'reflect.log'), 'utf8'); } catch { return []; }
  return log.split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

function makeTempGitRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'reflect-killrepo-'));
  execFileSync('git', ['init'], { cwd: dir });
  // macOS may resolve /private symlinks differently between mkdtemp and
  // git's own toplevel resolution — always use git's own answer as the
  // canonical root so it matches what run.mjs itself will compute.
  const gitRoot = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  return { dir, gitRoot };
}

function runHook({ cwd, memoryDir, configDir, transcript }) {
  const env = {
    ...process.env,
    REFLECT_DRY_RUN: '1',
    REFLECT_MEMORY_DIR: memoryDir,
    REFLECT_CONFIG_DIR: configDir,
    CLAUDE_REFLECT: '',
  };
  delete env.CLAUDE_REFLECT;
  execFileSync(
    'node',
    ['claude/reflect/hook/run.mjs', '--cwd', cwd, '--transcript', transcript, '--reason', 'logout'],
    { env, cwd: WORKTREE_ROOT },
  );
}

test('kill switch: repo on the killlist is skipped before the gate/distiller run', () => {
  const { dir: tempRepo, gitRoot } = makeTempGitRepo();
  const fixturePath = writeFixtureTranscript();
  const tempMem = mkdtempSync(join(tmpdir(), 'reflect-memdir-'));
  const tempConfig = mkdtempSync(join(tmpdir(), 'reflect-config-'));
  writeFileSync(join(tempConfig, 'repo-killlist.json'), JSON.stringify([gitRoot]));

  runHook({ cwd: tempRepo, memoryDir: tempMem, configDir: tempConfig, transcript: fixturePath });

  const lines = readLogLines(tempMem);
  const skipLine = lines.find((l) => l.event === 'skip');
  assert.ok(skipLine, 'expected a skip log line');
  assert.equal(skipLine.reason, 'repo-killed');
  assert.ok(!lines.some((l) => l.event === 'gate' && l.run === true), 'no gate:run=true line should appear');
});

test('kill switch: repo NOT on the killlist reaches the gate => run:true', () => {
  const { dir: tempRepo, gitRoot } = makeTempGitRepo();
  void gitRoot; // unused — killlist is empty regardless of this repo's root
  const fixturePath = writeFixtureTranscript();
  const tempMem = mkdtempSync(join(tmpdir(), 'reflect-memdir-'));
  const tempConfig = mkdtempSync(join(tmpdir(), 'reflect-config-'));
  writeFileSync(join(tempConfig, 'repo-killlist.json'), JSON.stringify([]));

  runHook({ cwd: tempRepo, memoryDir: tempMem, configDir: tempConfig, transcript: fixturePath });

  const gateLine = readGateLine(tempMem);
  assert.equal(gateLine.run, true);
});
