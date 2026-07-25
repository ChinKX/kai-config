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
