import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide } from '../skill/reflect-review/decide.mjs';
import { enqueue, appendLedger, sessionsSinceAudit, recordAudit } from '../lib/queue.mjs';

const setup = (proposal) => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  writeFileSync(join(md, 'MEMORY.md'), '## Index\n');
  return { md, file: enqueue(md, proposal) };
};
const ledger = (md) =>
  readFileSync(join(md, '.reflect', 'state.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const P = { verdict: 'ADD', kind: 'project', target: 'project_build.md', proposed: 'uses pnpm', sessionId: 's1' };

test('accept applies, consumes the queue entry, and records the decision', () => {
  const { md, file } = setup(P);
  decide(md, { file, proposal: P, decision: 'accept' });

  assert.ok(existsSync(join(md, 'project_build.md')), 'memory file written');
  assert.ok(!existsSync(file), 'queue entry consumed');

  const [rec] = ledger(md);
  assert.equal(rec.event, 'review');
  assert.equal(rec.decision, 'accept');
  assert.equal(rec.target, 'project_build.md');
  assert.equal(rec.ok, true);
  assert.equal(rec.consumed, true);
  assert.equal(rec.edited, false);
  assert.match(rec.ts, /^\d{4}-\d{2}-\d{2}T/);
});

test('edit writes the user text and records that it changed, not the original', () => {
  const { md, file } = setup(P);
  decide(md, { file, proposal: P, decision: 'edit', proposed: 'uses pnpm, never npm' });

  const body = readFileSync(join(md, 'project_build.md'), 'utf8');
  assert.match(body, /never npm/, "the user's text is what lands in memory");

  const [rec] = ledger(md);
  assert.equal(rec.decision, 'edit');
  assert.equal(rec.edited, true);
  assert.match(rec.originalDigest, /^[0-9a-f]{16}$/);
  // the pre-edit wording is often exactly what the edit removed — never kept
  const raw = readFileSync(join(md, '.reflect', 'state.jsonl'), 'utf8');
  assert.doesNotMatch(raw, /uses pnpm/);
});

test('skip applies nothing and leaves the entry queued for later', () => {
  const { md, file } = setup(P);
  decide(md, { file, proposal: P, decision: 'skip' });

  assert.ok(!existsSync(join(md, 'project_build.md')), 'nothing written to memory');
  assert.ok(existsSync(file), 'skip means not now, so it stays queued');

  const [rec] = ledger(md);
  assert.equal(rec.decision, 'skip');
  assert.equal(rec.consumed, false);
});

test('skipping twice records both decisions', () => {
  const { md, file } = setup(P);
  decide(md, { file, proposal: P, decision: 'skip' });
  decide(md, { file, proposal: P, decision: 'skip' });
  assert.equal(ledger(md).filter((r) => r.event === 'review').length, 2);
});

test('reject consumes the entry and dismisses it by digest, not by text', () => {
  const { md, file } = setup(P);
  decide(md, { file, proposal: P, decision: 'reject', note: 'not durable' });

  assert.ok(!existsSync(join(md, 'project_build.md')));
  assert.ok(!existsSync(file), 'a reject leaves the queue');

  const raw = readFileSync(join(md, '.reflect', 'dismissed.jsonl'), 'utf8');
  const dis = JSON.parse(raw.trim());
  assert.equal(dis.target, 'project_build.md');
  assert.match(dis.digest, /^[0-9a-f]{16}$/);
  assert.equal(dis.note, 'not durable');
  assert.doesNotMatch(raw, /uses pnpm/, 'rejected content must not be retained verbatim');

  assert.equal(ledger(md)[0].decision, 'reject');
});

test('a failed apply still records the decision, then rethrows', () => {
  const { md, file } = setup(P);
  const bad = { ...P, target: '../escape.md' };
  assert.throws(() => decide(md, { file, proposal: bad, decision: 'accept' }), /invalid target/i);

  const [rec] = ledger(md);
  assert.equal(rec.decision, 'accept');
  assert.equal(rec.ok, false);
  assert.match(rec.error, /invalid target/i);
  assert.ok(existsSync(file), 'a failed apply must not consume the entry');
});

test('rejects a traversing queue filename instead of unlinking outside the queue', () => {
  const { md } = setup(P);
  const outsider = join(md, 'keep-me.json');
  writeFileSync(outsider, '{}');
  assert.throws(
    () => decide(md, { file: '../../keep-me.json', proposal: P, decision: 'reject' }),
    /invalid queue file/i,
  );
  assert.ok(existsSync(outsider), 'nothing outside the queue dir may be removed');
});

test('rejects an unknown decision rather than silently doing nothing', () => {
  const { md, file } = setup(P);
  assert.throws(() => decide(md, { file, proposal: P, decision: 'maybe' }), /unknown decision/i);
});

test('sessionsSinceAudit counts sessions and resets at an audit marker', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  assert.equal(sessionsSinceAudit(md), 0, 'no ledger yet');

  appendLedger(md, { event: 'session-end' });
  appendLedger(md, { event: 'session-end' });
  assert.equal(sessionsSinceAudit(md), 2);

  recordAudit(md, { candidates: 3 });
  assert.equal(sessionsSinceAudit(md), 0, 'the audit marker resets the count');

  appendLedger(md, { event: 'session-end' });
  decide(md, { file: enqueue(md, P), proposal: P, decision: 'skip' });
  assert.equal(sessionsSinceAudit(md), 1, 'review records are not sessions');
});
