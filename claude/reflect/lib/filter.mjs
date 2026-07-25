import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadConfig(dir) {
  const read = (f, flags) => JSON.parse(readFileSync(join(dir, f), 'utf8')).map(s => new RegExp(s, flags));
  return { pii: read('pii-patterns.json', 'g'), topics: read('topic-exclude.json', 'i') };
}

export function scrub(text, cfg) {
  let hadPII = false;
  let out = text;
  for (const re of cfg.pii) {
    if (!re.global) { // defensive: preserve old behaviour for non-global patterns
      out = out.replace(re, () => { hadPII = true; return '[REDACTED]'; });
      continue;
    }
    // `\b`-anchored PII patterns (e.g. 12-digit NRIC/account numbers) treat
    // `_` as a word character, so an ID glued into a filename or identifier
    // via underscore (e.g. "file_900101011234.md") silently evades the
    // boundary check and slips through unredacted. Detect matches against an
    // underscore-normalized probe (same length/offsets as `out`) so `_`
    // still acts as a delimiter, then redact only the matched span in the
    // real text — untouched characters (including real underscores) survive.
    const probe = out.replace(/_/g, ' ');
    const matches = [...probe.matchAll(re)];
    if (!matches.length) continue;
    hadPII = true;
    let rebuilt = '';
    let last = 0;
    for (const m of matches) {
      rebuilt += out.slice(last, m.index) + '[REDACTED]';
      last = m.index + m[0].length;
    }
    out = rebuilt + out.slice(last);
  }
  return { text: out, hadPII };
}

export function isExcludedTopic(text, cfg) {
  return cfg.topics.some(re => re.test(text));
}
