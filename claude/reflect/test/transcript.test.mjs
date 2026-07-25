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
