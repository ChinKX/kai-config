import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scrub, isExcludedTopic } from '../lib/filter.mjs';

const cfg = {
  pii: [/\b\d{6}-\d{2}-\d{4}\b/g, /\b\d{12}\b/g],          // NRIC formatted + run-together
  topics: [/\bAML\b/i, /credit\s+decision/i, /complaint/i],
};

test('scrub redacts NRIC in both formats and flags hadPII', () => {
  const r = scrub('cust 900101-01-1234 acct 900101011234 ok', cfg);
  assert.equal(r.hadPII, true);
  assert.ok(!/900101/.test(r.text));
  assert.match(r.text, /\[REDACTED\]/);
});
test('clean engineering text is untouched', () => {
  const r = scrub('builds with pnpm --filter web build', cfg);
  assert.equal(r.hadPII, false);
  assert.equal(r.text, 'builds with pnpm --filter web build');
});
test('topic exclusion catches AML/credit/complaints', () => {
  assert.equal(isExcludedTopic('the credit decision cutoff is 620', cfg), true);
  assert.equal(isExcludedTopic('refactor the button component', cfg), false);
});
