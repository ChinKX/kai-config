import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enqueue, readQueue, appendLedger } from '../lib/queue.mjs';

test('enqueue then readQueue round-trips a proposal', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  enqueue(md, { verdict: 'ADD', sessionId: 's1', proposed: 'x' });
  const q = readQueue(md);
  assert.equal(q.length, 1);
  assert.equal(q[0].proposal.verdict, 'ADD');
});
test('appendLedger writes newline-delimited JSON', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  appendLedger(md, { a: 1 });
  appendLedger(md, { a: 2 });
  const lines = readFileSync(join(md, '.reflect', 'state.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[1]).a, 2);
});
