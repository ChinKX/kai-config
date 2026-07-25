import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processProposals } from '../distiller/distill.mjs';
import { readQueue } from '../lib/queue.mjs';

const cfg = { pii: [/(?<![0-9])\d{12}(?![0-9])/g], topics: [/credit\s+decision/i] };

test('drops excluded-topic proposals, scrubs PII, strips raw excerpts', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  const raw = [
    { verdict: 'ADD', sessionId: 's', proposed: 'credit decision cutoff is 620', evidence: {} },
    { verdict: 'ADD', sessionId: 's', proposed: 'acct 900101011234 uses pnpm',
      evidence: { excerpt: 'RAW 900101011234', paraphrase: 'acct 900101011234 note' } },
  ];
  const r = processProposals(raw, { memoryDir: md, cfg });
  assert.equal(r.dropped, 1);
  assert.equal(r.written, 1);
  const q = readQueue(md);
  assert.equal(q.length, 1);
  assert.ok(!/900101011234/.test(JSON.stringify(q[0].proposal)));  // scrubbed everywhere
  assert.equal(q[0].proposal.evidence.excerpt, undefined);          // raw excerpt stripped
});

test('allowlist: scrubs PII in target, drops unknown top-level + non-allowlisted evidence keys', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  const raw = [{ verdict: 'ADD', sessionId: 's', kind: 'project', target: 'file_900101011234.md',
    proposed: 'uses pnpm', rawDump: '900101011234', evidence: { quote: 'RAW 900101011234', pointer: 'transcript:L1' } }];
  const r = processProposals(raw, { memoryDir: md, cfg });
  assert.equal(r.written, 1);
  const q = readQueue(md);
  const s = JSON.stringify(q[0].proposal);
  assert.ok(!/900101011234/.test(s));                 // no raw PII anywhere in the queued object
  assert.equal(q[0].proposal.rawDump, undefined);     // unknown top-level field dropped
  assert.equal(q[0].proposal.evidence.quote, undefined); // non-allowlisted evidence key dropped
});

test('drops a proposal whose excluded topic hides in the paraphrase', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  const raw = [{ verdict: 'ADD', sessionId: 's', proposed: 'refactor button',
    evidence: { paraphrase: 'this is about the credit decision cutoff' } }];
  const r = processProposals(raw, { memoryDir: md, cfg });
  assert.equal(r.dropped, 1);
  assert.equal(r.written, 0);
});

test('scrubs PII in a non-array supersedes string', () => {
  const md = mkdtempSync(join(tmpdir(), 'refl-'));
  const raw = [{ verdict: 'ADD', sessionId: 's', proposed: 'uses pnpm',
    supersedes: 'raw note acct 900101011234 inline', evidence: {} }];
  const r = processProposals(raw, { memoryDir: md, cfg });
  assert.equal(r.written, 1);
  assert.ok(!/900101011234/.test(JSON.stringify(readQueue(md)[0].proposal)));
});
