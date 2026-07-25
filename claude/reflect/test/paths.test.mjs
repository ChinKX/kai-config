import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, memoryDirFor } from '../lib/paths.mjs';
import { homedir } from 'node:os';

test('slugify replaces / and . with -', () => {
  assert.equal(slugify('/tmp/proj/frontend'), '-tmp-proj-frontend');
});

test('memoryDirFor uses git root, not cwd', () => {
  const fakeRun = () => '/tmp/proj/frontend\n';
  const dir = memoryDirFor('/tmp/proj/frontend/src/app', { run: fakeRun });
  assert.equal(dir, `${homedir()}/.claude/projects/-tmp-proj-frontend/memory`);
});
