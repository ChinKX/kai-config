import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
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

test('gather with transcriptDirs exercises cache read/write path and ageDays >= 0', () => {
  const memoryDir = mkdtempSync(join(tmpdir(), 'reflect-mem-'));
  const transcriptDir = mkdtempSync(join(tmpdir(), 'reflect-transcript-'));

  // Create a topic file with distinctive terms
  const topicContent = 'This memory discusses authentication workflows and security protocols extensively.';
  writeFileSync(join(memoryDir, 'topic-security.md'), topicContent);

  // Create a .jsonl transcript file with a properly formatted record
  const transcriptFile = join(transcriptDir, 'session-001.jsonl');
  const record = {
    sessionId: 'session-001',
    message: {
      content: 'Authentication workflows and security protocols are critical for application design.'
    }
  };
  writeFileSync(transcriptFile, JSON.stringify(record) + '\n');

  const now = Date.now();
  const result = gather(memoryDir, { transcriptDirs: [transcriptDir], now });

  // Verify basic result structure
  assert.equal(result.memories.length, 1);
  const mem = result.memories[0];
  assert.equal(mem.file, 'topic-security.md');
  assert.equal(typeof mem.bytes, 'number');
  assert.equal(typeof mem.ageDays, 'number');
  assert.equal(typeof mem.recall, 'number');

  // Verify ageDays is never negative (Fix 1 guard)
  assert.ok(mem.ageDays >= 0, `ageDays should be >= 0, got ${mem.ageDays}`);

  // Verify recall is a number (it should be > 0 since terms match)
  assert.equal(typeof mem.recall, 'number');
  assert.ok(mem.recall >= 0);

  // Verify the cache file was created at the expected path
  const cachePath = join(memoryDir, '.reflect', 'cache', 'recall.json');
  assert.ok(existsSync(cachePath), `Cache file should exist at ${cachePath}`);

  // Verify the cache contains valid JSON with transcript data
  const cacheContent = readFileSync(cachePath, 'utf8');
  const cache = JSON.parse(cacheContent);
  assert.equal(typeof cache, 'object');
  // The cache key is "filePath:mtimeMs:size"
  const cacheKeys = Object.keys(cache);
  assert.ok(cacheKeys.length > 0, 'Cache should contain at least one entry');
  // Each cache entry value should be an object with term -> sessions mapping
  for (const key of cacheKeys) {
    assert.equal(typeof cache[key], 'object', `Cache entry for ${key} should be an object`);
  }
});
