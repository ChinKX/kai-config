// distiller/distill.mjs
import { scrub, isExcludedTopic } from '../lib/filter.mjs';
import { enqueue, logLine } from '../lib/queue.mjs';

const TOP_KEYS = ['verdict', 'origin', 'kind', 'scope', 'target', 'proposed', 'supersedes', 'source', 'confidence', 'sessionId'];
const EVIDENCE_KEYS = ['pointer', 'paraphrase', 'sightings', 'auditScore'];
const asStr = (v) => (typeof v === 'string' ? v : '');
const scrubStr = (v, cfg, flag) => {
  if (typeof v !== 'string') return v;
  const s = scrub(v, cfg);
  if (s.hadPII) flag.hadPII = true;
  return s.text;
};

export function processProposals(rawProposals, { memoryDir, cfg }) {
  let written = 0, dropped = 0;
  for (const p of rawProposals) {
    const rawEv = (p && typeof p.evidence === 'object' && p.evidence) ? p.evidence : {};
    // topic-exclusion over ALL free-text, not just `proposed`
    const combined = [p?.proposed, rawEv.paraphrase, p?.target].map(asStr).join(' \n ');
    if (isExcludedTopic(combined, cfg)) {
      dropped++;
      logLine(memoryDir, { event: 'drop', reason: 'excluded-topic', sessionId: asStr(p?.sessionId) });
      continue;
    }
    const flag = { hadPII: false };
    // rebuild top-level from an allowlist; unknown fields are discarded by construction
    const out = {};
    for (const k of TOP_KEYS) if (p[k] !== undefined) out[k] = p[k];
    out.proposed = scrubStr(out.proposed, cfg, flag);
    out.target = scrubStr(out.target, cfg, flag);
    if (Array.isArray(out.supersedes)) out.supersedes = out.supersedes.map((x) => scrubStr(x, cfg, flag));
    // rebuild evidence from an allowlist — any raw-text key (excerpt/quote/etc.) is dropped by construction
    const ev = {};
    for (const k of EVIDENCE_KEYS) if (rawEv[k] !== undefined) ev[k] = rawEv[k];
    ev.paraphrase = scrubStr(ev.paraphrase, cfg, flag);
    ev.pointer = scrubStr(ev.pointer, cfg, flag);
    out.evidence = ev;
    if (flag.hadPII) logLine(memoryDir, { event: 'redacted', sessionId: asStr(p?.sessionId) });
    enqueue(memoryDir, out);
    written++;
  }
  return { written, dropped };
}
