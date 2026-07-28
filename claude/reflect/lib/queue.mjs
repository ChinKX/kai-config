import { mkdirSync, writeFileSync, renameSync, readdirSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

let seq = 0;
const reflectDir = (md) => { const d = join(md, '.reflect'); mkdirSync(join(d, 'queue'), { recursive: true }); return d; };

/**
 * sessionId reaches us straight from model output, so it can be any string —
 * or not a string at all. Allowlist the charset rather than blocking `../`,
 * so it can never widen the path the queue file is written to.
 */
const safeId = (v) =>
  (typeof v === 'string' ? v : '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'sess';

export function enqueue(memoryDir, proposal) {
  const d = reflectDir(memoryDir);
  const name = `${safeId(proposal?.sessionId)}-${process.pid}-${seq++}.json`;
  const dest = join(d, 'queue', name);
  const tmp = `${dest}.tmp`;
  writeFileSync(tmp, JSON.stringify(proposal, null, 2));
  renameSync(tmp, dest);           // atomic on same filesystem
  return dest;
}

/**
 * Queued proposals, skipping any file that is unreadable or not valid JSON —
 * one corrupt entry must not block the whole review. Skips go to reflect.log,
 * which the review already surfaces, so they are not lost silently.
 */
export function readQueue(memoryDir) {
  const dir = join(memoryDir, '.reflect', 'queue');
  let files = [];
  try { files = readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return []; }
  return files.flatMap((f) => {
    const file = join(dir, f);
    try { return [{ file, proposal: JSON.parse(readFileSync(file, 'utf8')) }]; }
    catch { logLine(memoryDir, { event: 'queue-skip', reason: 'unreadable', file: f }); return []; }
  });
}

const appendJsonl = (memoryDir, file, obj) =>
  appendFileSync(join(reflectDir(memoryDir), file), JSON.stringify(obj) + '\n');

export const appendLedger = (memoryDir, obj) => appendJsonl(memoryDir, 'state.jsonl', obj);

export const logLine = (memoryDir, obj) => appendJsonl(memoryDir, 'reflect.log', obj);

/** Rejected proposals, so the same lesson is not proposed forever. */
export const appendDismissed = (memoryDir, obj) => appendJsonl(memoryDir, 'dismissed.jsonl', obj);

/** Ledger records oldest-first; unparseable lines are skipped, not fatal. */
export function readLedger(memoryDir) {
  let raw;
  try { raw = readFileSync(join(memoryDir, '.reflect', 'state.jsonl'), 'utf8'); } catch { return []; }
  return raw.split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try { return [JSON.parse(line)]; } catch { return []; }
  });
}

/**
 * Derived from the ledger rather than stored in a counter file: the ledger is
 * append-only, so there is no separate piece of state to corrupt or reset.
 */
export function sessionsSinceAudit(memoryDir) {
  let n = 0;
  for (const rec of readLedger(memoryDir)) {
    if (rec?.event === 'audit') n = 0;
    else if (rec?.event === 'session-end') n++;
  }
  return n;
}

/** Marks an audit pass in the ledger; resets what sessionsSinceAudit counts. */
export const recordAudit = (memoryDir, obj = {}) =>
  appendLedger(memoryDir, { event: 'audit', ts: new Date().toISOString(), ...obj });
