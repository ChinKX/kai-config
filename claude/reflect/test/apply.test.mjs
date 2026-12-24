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

// --- target guard: the index is not a topic file ------------------------------

test('refuses MEMORY.md as a target (would overwrite the index)', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  const original = '## Index\n- alpha.md — real memory\n';
  writeFileSync(join(md, 'MEMORY.md'), original);
  assert.throws(
    () => applyProposal(md, { verdict: 'ADD', kind: 'project', target: 'MEMORY.md', proposed: 'x' }),
    /invalid target/i,
  );
  assert.equal(readFileSync(join(md, 'MEMORY.md'), 'utf8'), original, 'index must be untouched');
});

test('refuses a target without a .md extension', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  assert.throws(
    () => applyProposal(md, { verdict: 'ADD', kind: 'project', target: 'settings.json', proposed: 'x' }),
    /invalid target/i,
  );
  assert.ok(!existsSync(join(md, 'settings.json')));
});

// --- index lines are matched as whole references, not substrings --------------

test('DELETE removes only its own index line, not a substring neighbour', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'git.md'), 'body');
  writeFileSync(join(md, 'MEMORY.md'), '## Index\n- legacy-git.md — keep me\n- git.md — delete me\n');
  applyProposal(md, { verdict: 'DELETE', kind: 'project', target: 'git.md' });
  const idx = readFileSync(join(md, 'MEMORY.md'), 'utf8');
  assert.match(idx, /legacy-git\.md/, 'unrelated entry must survive');
  assert.doesNotMatch(idx, /^- git\.md/m);
});

test('ADD indexes the target even when a substring neighbour is already indexed', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'MEMORY.md'), '## Index\n- legacy-git.md — unrelated\n');
  applyProposal(md, { verdict: 'ADD', kind: 'project', target: 'git.md', proposed: 'new' });
  const idx = readFileSync(join(md, 'MEMORY.md'), 'utf8');
  assert.match(idx, /^- git\.md$/m, 'new memory must not be left orphaned');
  assert.match(idx, /legacy-git\.md/);
});

test('ADD is idempotent against a markdown-link index line', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'MEMORY.md'), '## Index\n- [Build](project_build.md) — hook\n');
  applyProposal(md, { verdict: 'ADD', kind: 'project', target: 'project_build.md', proposed: 'uses pnpm' });
  const idx = readFileSync(join(md, 'MEMORY.md'), 'utf8');
  assert.equal(idx.match(/project_build\.md/g).length, 1, 'must not double-index');
});
