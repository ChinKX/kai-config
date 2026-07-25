import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../hook/gate-cli.mjs';
import { capTranscript, parseModelJson } from '../hook/run.mjs';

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
