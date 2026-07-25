import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { processProposals } from '../distiller/distill.mjs';
import { readQueue } from '../lib/queue.mjs';

const cfg = { pii: [/\b\d{12}\b/g], topics: [/credit\s+decision/i] };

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
