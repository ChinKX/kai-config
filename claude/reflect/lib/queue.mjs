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

export function readQueue(memoryDir) {
  const dir = join(memoryDir, '.reflect', 'queue');
  let files = [];
  try { files = readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return []; }
  return files.map(f => ({ file: join(dir, f), proposal: JSON.parse(readFileSync(join(dir, f), 'utf8')) }));
}

const appendJsonl = (memoryDir, file, obj) =>
  appendFileSync(join(reflectDir(memoryDir), file), JSON.stringify(obj) + '\n');

export const appendLedger = (memoryDir, obj) => appendJsonl(memoryDir, 'state.jsonl', obj);

export const logLine = (memoryDir, obj) => appendJsonl(memoryDir, 'reflect.log', obj);
