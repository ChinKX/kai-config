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
// sessionId is model output, so it must never widen the write path.
test('enqueue confines a path-traversal sessionId to the queue dir', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  const dest = enqueue(md, { verdict: 'ADD', sessionId: '../../../pwned', proposed: 'x' });
  assert.ok(dest.startsWith(join(md, '.reflect', 'queue') + '/'), `escaped the queue dir: ${dest}`);
  assert.ok(!dest.includes('..'));
  assert.equal(readQueue(md).length, 1);
});

test('enqueue tolerates a non-string sessionId without coercing it into the name', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  const dest = enqueue(md, { verdict: 'ADD', sessionId: {}, proposed: 'x' });
  assert.ok(dest.startsWith(join(md, '.reflect', 'queue') + '/'));
  assert.doesNotMatch(dest, /object|Object/);
});

test('appendLedger writes newline-delimited JSON', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  appendLedger(md, { a: 1 });
  appendLedger(md, { a: 2 });
  const lines = readFileSync(join(md, '.reflect', 'state.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[1]).a, 2);
});
