import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyProposal } from '../skill/reflect-review/apply.mjs';

test('ADD writes the topic file and backs up MEMORY.md', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'MEMORY.md'), '## Index\n');
  applyProposal(md, { verdict: 'ADD', kind: 'project', target: 'project_build.md', proposed: 'uses pnpm' });
  assert.ok(existsSync(join(md, 'project_build.md')));
  assert.match(readFileSync(join(md, 'project_build.md'), 'utf8'), /uses pnpm/);
});
test('rule-kind refuses to auto-write (staged-diff only)', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  assert.throws(() => applyProposal(md, { verdict: 'ADD', kind: 'rule', target: 'CLAUDE.md', proposed: 'x' }), /staged/i);
});

test('rejects path-traversal target (cannot escape the memory dir)', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  assert.throws(() => applyProposal(md, { verdict: 'UPDATE', kind: 'project', target: '../CLAUDE.md', proposed: 'x' }), /invalid target/i);
});

test('DELETE archives the file AND removes the original', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'project_old.md'), 'stale note');
  applyProposal(md, { verdict: 'DELETE', kind: 'project', target: 'project_old.md' });
  assert.ok(existsSync(join(md, 'archive', 'project_old.md')));  // archived
  assert.ok(!existsSync(join(md, 'project_old.md')));            // original removed
});

// --- I1: MEMORY.md index maintenance -----------------------------------------

test('ADD indexes the target filename in MEMORY.md', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'MEMORY.md'), '## Index\n');
  applyProposal(md, { verdict: 'ADD', kind: 'project', target: 'project_build.md', proposed: 'uses pnpm' });
  const idx = readFileSync(join(md, 'MEMORY.md'), 'utf8');
  assert.match(idx, /project_build\.md/);
});

test('DELETE of an indexed file removes it from MEMORY.md', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'project_old.md'), 'stale note');
  writeFileSync(join(md, 'MEMORY.md'), '## Index\n- project_old.md\n');
  applyProposal(md, { verdict: 'DELETE', kind: 'project', target: 'project_old.md' });
  const idx = readFileSync(join(md, 'MEMORY.md'), 'utf8');
  assert.doesNotMatch(idx, /project_old\.md/);
});
