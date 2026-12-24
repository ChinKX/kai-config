// distiller/distill.mjs
import { scrub, isExcludedTopic } from '../lib/filter.mjs';
import { enqueue, logLine } from '../lib/queue.mjs';

const TOP_KEYS = ['verdict', 'origin', 'kind', 'scope', 'target', 'proposed', 'supersedes', 'source', 'confidence', 'sessionId'];
const EVIDENCE_KEYS = ['pointer', 'paraphrase', 'sightings', 'auditScore'];
const asStr = (v) => (typeof v === 'string' ? v : '');

/** Copy only `keys` across — anything not named is dropped by construction. */
function pick(src, keys) {
  const out = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

function scrubDeep(v, cfg, flag) {
  if (typeof v === 'string') {
    const s = scrub(v, cfg);
    if (s.hadPII) flag.hadPII = true;
    return s.text;
  }
  if (Array.isArray(v)) return v.map((x) => scrubDeep(x, cfg, flag));
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) o[k] = scrubDeep(v[k], cfg, flag);
    return o;
  }
  return v;
}

function collectStrings(v, acc = []) {
  if (typeof v === 'string') acc.push(v);
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, acc);
  else if (v && typeof v === 'object') for (const k of Object.keys(v)) collectStrings(v[k], acc);
  return acc;
}

export function processProposals(rawProposals, { memoryDir, cfg }) {
  let written = 0, dropped = 0;
  for (const p of rawProposals) {
    // parseModelJson only guarantees an array — entries can be null or scalars.
    // Drop a bad entry rather than letting it take the whole batch down.
    if (!p || typeof p !== 'object' || Array.isArray(p)) {
      dropped++;
      logLine(memoryDir, { event: 'drop', reason: 'malformed-proposal' });
      continue;
    }
    const rawEv = (typeof p.evidence === 'object' && p.evidence) ? p.evidence : {};
    // rebuild from allowlists; unknown fields dropped by construction
    const out = pick(p, TOP_KEYS);
    out.evidence = pick(rawEv, EVIDENCE_KEYS);
    // topic-exclusion over ALL free-text (pre-scrub)
    if (isExcludedTopic(collectStrings(out).join(' \n '), cfg)) {
      dropped++;
      logLine(memoryDir, { event: 'drop', reason: 'excluded-topic', sessionId: asStr(p.sessionId) });
      continue;
    }
    // scrub every string value anywhere in the allowlisted object
    const flag = { hadPII: false };
    const scrubbed = scrubDeep(out, cfg, flag);
    if (flag.hadPII) logLine(memoryDir, { event: 'redacted', sessionId: asStr(p.sessionId) });
    enqueue(memoryDir, scrubbed);
    written++;
  }
  return { written, dropped };
}
