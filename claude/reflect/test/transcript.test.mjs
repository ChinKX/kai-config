import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript } from '../lib/transcript.mjs';

const jsonl = [
  JSON.stringify({ type: 'mode', mode: 'default' }),
  JSON.stringify({ type: 'user', isSidechain: false, message: { role: 'user', content: 'fix the build' } }),
  JSON.stringify({ type: 'assistant', isSidechain: false, message: { role: 'assistant', content: [
    { type: 'text', text: 'on it' },
    { type: 'tool_use', name: 'Edit', input: {} },
  ] } }),
  JSON.stringify({ type: 'assistant', isSidechain: true, message: { role: 'assistant', content: 'sidechain noise' } }),
].join('\n');

test('parses messages, drops sidechain + non-message, counts edits/turns', () => {
  const r = parseTranscript(jsonl);
  assert.equal(r.messages.length, 2);
  assert.equal(r.messages[0].text, 'fix the build');
  assert.equal(r.editCount, 1);
  assert.equal(r.turnCount, 2);
});

test('user record with only tool_result block does not increase turnCount', () => {
  const jsonl = JSON.stringify({ type: 'user', message: { role: 'user', content: [
    { type: 'tool_result', content: 'result text' }
  ] } });
  const r = parseTranscript(jsonl);
  assert.equal(r.messages.length, 0);
  assert.equal(r.turnCount, 0);
});

test('TodoWrite is not counted as a file edit', () => {
  const lines = [
    { type: 'user', message: { role: 'user', content: 'plan this out' } },
    { type: 'assistant', message: { role: 'assistant', content: [
      { type: 'text', text: 'planning' },
      { type: 'tool_use', name: 'TodoWrite', input: {} },
    ] } },
  ].map((r) => JSON.stringify(r)).join('\n');
  assert.equal(parseTranscript(lines).editCount, 0);
});

test('the real edit tool names are still counted', () => {
  for (const name of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'str_replace_editor']) {
    const lines = JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'text', text: 'x' }, { type: 'tool_use', name, input: {} }] },
    });
    assert.equal(parseTranscript(lines).editCount, 1, `${name} should count as an edit`);
  }
});

test('tool_use Edit block on user record does not increase editCount', () => {
  const jsonl = JSON.stringify({ type: 'user', message: { role: 'user', content: [
    { type: 'tool_use', name: 'Edit', input: {} }
  ] } });
  const r = parseTranscript(jsonl);
  assert.equal(r.editCount, 0);
});
