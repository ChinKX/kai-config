// distiller/distill.mjs
import { scrub, isExcludedTopic } from '../lib/filter.mjs';
import { enqueue, logLine } from '../lib/queue.mjs';

const TOP_KEYS = ['verdict', 'origin', 'kind', 'scope', 'target', 'proposed', 'supersedes', 'source', 'confidence', 'sessionId'];
const EVIDENCE_KEYS = ['pointer', 'paraphrase', 'sightings', 'auditScore'];
const asStr = (v) => (typeof v === 'string' ? v : '');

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
    const rawEv = (p && typeof p.evidence === 'object' && p.evidence) ? p.evidence : {};
    // rebuild from allowlists; unknown fields dropped by construction
    const out = {};
    for (const k of TOP_KEYS) if (p[k] !== undefined) out[k] = p[k];
    const ev = {};
    for (const k of EVIDENCE_KEYS) if (rawEv[k] !== undefined) ev[k] = rawEv[k];
    out.evidence = ev;
    // topic-exclusion over ALL free-text (pre-scrub)
    if (isExcludedTopic(collectStrings(out).join(' \n '), cfg)) {
      dropped++;
      logLine(memoryDir, { event: 'drop', reason: 'excluded-topic', sessionId: asStr(p?.sessionId) });
      continue;
    }
    // scrub every string value anywhere in the allowlisted object
    const flag = { hadPII: false };
    const scrubbed = scrubDeep(out, cfg, flag);
    if (flag.hadPII) logLine(memoryDir, { event: 'redacted', sessionId: asStr(p?.sessionId) });
    enqueue(memoryDir, scrubbed);
    written++;
  }
  return { written, dropped };
}
