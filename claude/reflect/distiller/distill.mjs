import { scrub, isExcludedTopic } from '../lib/filter.mjs';
import { enqueue } from '../lib/queue.mjs';

export function processProposals(rawProposals, { memoryDir, cfg }) {
  let written = 0, dropped = 0;
  for (const p of rawProposals) {
    if (isExcludedTopic(p.proposed || '', cfg)) { dropped++; continue; }
    const proposed = scrub(p.proposed || '', cfg).text;
    const ev = { ...(p.evidence || {}) };
    delete ev.excerpt;                                   // never persist raw excerpts
    if (ev.paraphrase) ev.paraphrase = scrub(ev.paraphrase, cfg).text;
    enqueue(memoryDir, { ...p, proposed, evidence: ev });
    written++;
  }
  return { written, dropped };
}
