import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, memoryDirFor } from '../lib/paths.mjs';
import { homedir } from 'node:os';

test('slugify replaces / and . with -', () => {
  assert.equal(slugify('/Users/k/Desktop/dev/frontend'), '-Users-k-Desktop-dev-frontend');
});

test('memoryDirFor uses git root, not cwd', () => {
  const fakeRun = () => '/Users/k/Desktop/dev/frontend\n';   // git root, even if cwd is a subdir
  const dir = memoryDirFor('/Users/k/Desktop/dev/frontend/src/app', { run: fakeRun });
  assert.equal(dir, `${homedir()}/.claude/projects/-Users-k-Desktop-dev-frontend/memory`);
});
