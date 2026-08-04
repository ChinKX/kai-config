import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scrub, isExcludedTopic, loadConfig } from '../lib/filter.mjs';

const cfg = {
  pii: [/\b\d{6}-\d{2}-\d{4}\b/g, /\b\d{12}\b/g],          // NRIC formatted + run-together
  topics: [/\bAML\b/i, /credit\s+decision/i, /complaint/i],
};

test('scrub redacts NRIC in both formats and flags hadPII', () => {
  const r = scrub('cust 000000-00-0000 acct 000000000000 ok', cfg);
  assert.equal(r.hadPII, true);
  assert.ok(!/000000/.test(r.text));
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

test('loadConfig reads pattern files and applies correct flags', () => {
  const dir = mkdtempSync(join(tmpdir(), 'refl-cfg-'));
  writeFileSync(join(dir, 'pii-patterns.json'), JSON.stringify(['\\b\\d{12}\\b']));
  writeFileSync(join(dir, 'topic-exclude.json'), JSON.stringify(['\\bAML\\b']));
  const cfg = loadConfig(dir);
  assert.ok(cfg.pii[0].flags.includes('g'));
  assert.ok(cfg.topics[0].flags.includes('i'));
  assert.equal(scrub('acct 000000000000 ok', cfg).hadPII, true);
  assert.equal(isExcludedTopic('this touches aml rules', cfg), true);
});

test('scrub is safe when the same global cfg.pii regex is reused across calls', () => {
  const cfg = { pii: [/\b\d{12}\b/g], topics: [] };
  const a = scrub('x 111111111111 y', cfg);
  const b = scrub('z 222222222222 w', cfg);
  assert.equal(a.hadPII, true);
  assert.equal(b.hadPII, true);
  assert.ok(!/111111111111/.test(a.text));
  assert.ok(!/222222222222/.test(b.text));
});

test('scrub redacts multiple matches of the same pattern in one string', () => {
  const cfg = { pii: [/\b\d{12}\b/g], topics: [] };
  const r = scrub('111111111111 and 222222222222', cfg);
  assert.ok(!/\d{12}/.test(r.text));
});
