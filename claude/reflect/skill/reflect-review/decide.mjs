import { createHash } from 'node:crypto';
import { existsSync, unlinkSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { applyProposal } from './apply.mjs';
import { appendLedger, appendDismissed } from '../../lib/queue.mjs';

const DECISIONS = new Set(['accept', 'edit', 'skip', 'reject']);
const QUEUE_NAME_RE = /^[A-Za-z0-9._-]+\.json$/;

const digest = (v) =>
  createHash('sha256').update(typeof v === 'string' ? v : '').digest('hex').slice(0, 16);

const asStr = (v) => (typeof v === 'string' ? v : null);

/**
 * `file` comes back through the review step, so it is treated the way the
 * apply target is. The path is always rebuilt inside the queue dir, which puts
 * traversal out of reach by construction — but a traversing input is rejected
 * rather than quietly normalised, so a caller bug cannot look like a decision
 * that was recorded and applied when it consumed nothing. `readQueue` hands
 * back full paths, so one is accepted when it really is the queue-dir path.
 */
function queuePath(memoryDir, file) {
  const raw = typeof file === 'string' ? file : '';
  const name = basename(raw);
  if (!QUEUE_NAME_RE.test(name)) {
    throw new Error(`invalid queue file: must be a bare *.json name (got ${JSON.stringify(file)})`);
  }
  const rebuilt = join(memoryDir, '.reflect', 'queue', name);
  if (raw !== name && resolve(raw) !== resolve(rebuilt)) {
    throw new Error(`invalid queue file: ${JSON.stringify(file)} is outside the queue dir`);
  }
  return rebuilt;
}

/**
 * The single entry point for a human review decision. Every decision leaves a
 * `review` record in the ledger — including one that fails to apply, because a
 * decision that was made and attempted is still a decision.
 *
 *   accept  apply, consume the queue entry
 *   edit    apply the user's text, consume the queue entry
 *   skip    nothing applied, entry stays queued for a later review
 *   reject  nothing applied, entry consumed and noted in dismissed.jsonl
 *
 * An edit does NOT retain the distiller's original wording: editing is often
 * how something gets stripped, so keeping the pre-edit text would defeat the
 * edit. The record carries a digest of it, which is enough to tell that the
 * text changed and to recognise the same proposal again.
 */
export function decide(memoryDir, { file, proposal, decision, proposed, note } = {}) {
  if (!DECISIONS.has(decision)) {
    throw new Error(`unknown decision: ${JSON.stringify(decision)} (expected ${[...DECISIONS].join(' | ')})`);
  }
  if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) {
    throw new Error('decide requires the proposal being decided on');
  }

  const path = queuePath(memoryDir, file);
  const edited = decision === 'edit';
  const applies = decision === 'accept' || edited;

  const record = {
    event: 'review',
    decision,
    target: asStr(proposal.target),
    kind: asStr(proposal.kind),
    verdict: asStr(proposal.verdict),
    sessionId: asStr(proposal.sessionId),
    edited,
    ts: new Date().toISOString(),
  };
  if (edited) record.originalDigest = digest(proposal.proposed);

  let result = null;
  if (applies) {
    const toApply = edited
      ? { ...proposal, proposed: typeof proposed === 'string' ? proposed : proposal.proposed }
      : proposal;
    try {
      result = applyProposal(memoryDir, toApply);
    } catch (err) {
      record.ok = false;
      record.error = String(err?.message ?? err);
      appendLedger(memoryDir, record);
      throw err;
    }
  }
  record.ok = true;

  // Consumed after the write lands, so a crash in between leaves the proposal
  // queued (re-reviewable) rather than silently dropped. A failure to unlink is
  // recorded, not thrown: the memory write already succeeded.
  if (decision !== 'skip') {
    try {
      if (existsSync(path)) unlinkSync(path);
      record.consumed = true;
    } catch (err) {
      record.consumed = false;
      record.error = `queue entry not consumed: ${String(err?.message ?? err)}`;
    }
  } else {
    record.consumed = false;
  }

  if (decision === 'reject') {
    appendDismissed(memoryDir, {
      target: record.target,
      digest: digest(proposal.proposed),
      note: typeof note === 'string' ? note.slice(0, 200) : undefined,
      ts: record.ts,
    });
  }

  appendLedger(memoryDir, record);
  return { record, ...(result ?? {}) };
}
