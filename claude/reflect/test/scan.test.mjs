import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scoreMemory, gather } from '../audit/scan.mjs';

const axes = { generality: 2, relevance: 2, currency: 2, nonRedundancy: 2, frequency: 1, specificity: 1 };

test('high score keeps', () => {
  assert.equal(scoreMemory({ axes }, {}).verdict, 'KEEP');       // total 10
});
test('repo contradiction overrides to DROP regardless of score', () => {
  assert.equal(scoreMemory({ axes }, { contradicted: true }).verdict, 'DROP');
});
test('low score drops', () => {
  const low = { generality: 1, relevance: 1, currency: 0, nonRedundancy: 1, frequency: 0, specificity: 1 };
  assert.equal(scoreMemory({ axes: low }, {}).verdict, 'DROP');   // total 4
});

test('gather reads topic files, computes stats, and flags missing index entries', () => {
  const memoryDir = mkdtempSync(join(tmpdir(), 'reflect-mem-'));
  writeFileSync(join(memoryDir, 'topic-alpha.md'), 'This memory discusses authentication workflows extensively.');
  writeFileSync(join(memoryDir, 'topic-beta.md'), 'This memory discusses deployment pipelines extensively.');
  writeFileSync(join(memoryDir, 'MEMORY.md'), '## Index\n- topic-alpha.md\n');

  const now = Date.now();
  const result = gather(memoryDir, { now });

  assert.equal(result.memories.length, 2);
  for (const m of result.memories) {
    assert.equal(typeof m.bytes, 'number');
    assert.equal(typeof m.ageDays, 'number');
    assert.equal(typeof m.recall, 'number');
  }
  assert.ok(result.index.missingFromIndex.includes('topic-beta.md'));
  assert.ok(!result.index.missingFromIndex.includes('topic-alpha.md'));
});
