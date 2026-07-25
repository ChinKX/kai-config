import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldReflect } from '../lib/gate.mjs';

const mk = (turns, editCount, texts = []) => ({
  messages: [...Array(turns)].map((_, i) => ({ role: 'user', text: texts[i] || 'x' })),
  editCount, turnCount: turns,
});

test('trivial 2-turn single-edit session does NOT pass (grouping is (edit||corr) && turns)', () => {
  assert.equal(shouldReflect({ parsed: mk(2, 1), reason: 'logout' }).pass, false);
});
test('6+ turns with an edit passes', () => {
  assert.equal(shouldReflect({ parsed: mk(6, 1), reason: 'logout' }).pass, true);
});
test('6+ turns, no edit, but a correction passes', () => {
  const p = mk(6, 0, ['no, use pnpm not npm']);
  assert.equal(shouldReflect({ parsed: p, reason: 'logout' }).pass, true);
});
test('clear/resume reason never passes', () => {
  assert.equal(shouldReflect({ parsed: mk(9, 3), reason: 'clear' }).pass, false);
});
test('6+ turns, valid reason, but no edit and no correction does NOT pass', () => {
  assert.equal(shouldReflect({ parsed: mk(8, 0), reason: 'logout' }).pass, false);
});
test('resume reason never passes', () => {
  assert.equal(shouldReflect({ parsed: mk(9, 3), reason: 'resume' }).pass, false);
});
