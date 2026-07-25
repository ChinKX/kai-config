import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide } from '../hook/gate-cli.mjs';
import { capTranscript, parseModelJson } from '../hook/run.mjs';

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
  const fixturePath = writeFixtureTranscript();
  const tempMemDir = mkdtempSync(join(tmpdir(), 'reflect-memdir-'));
  const env = { ...process.env, REFLECT_DRY_RUN: '1', REFLECT_MEMORY_DIR: tempMemDir };
  delete env.CLAUDE_REFLECT;

  execFileSync(
    'node',
    ['claude/reflect/hook/run.mjs', '--cwd', '/tmp', '--transcript', fixturePath, '--reason', 'logout'],
    { env, cwd: WORKTREE_ROOT },
  );

  const gateLine = readGateLine(tempMemDir);
  assert.equal(gateLine.run, true);
});

test('dispatcher (CLAUDE_REFLECT=1): recursive distiller-owned invocation is skipped => run:false', () => {
  const fixturePath = writeFixtureTranscript();
  const tempMemDir = mkdtempSync(join(tmpdir(), 'reflect-memdir-'));
  const env = {
    ...process.env,
    REFLECT_DRY_RUN: '1',
    REFLECT_MEMORY_DIR: tempMemDir,
    CLAUDE_REFLECT: '1',
  };

  execFileSync(
    'node',
    ['claude/reflect/hook/run.mjs', '--cwd', '/tmp', '--transcript', fixturePath, '--reason', 'logout'],
    { env, cwd: WORKTREE_ROOT },
  );

  const gateLine = readGateLine(tempMemDir);
  assert.equal(gateLine.run, false);
});
