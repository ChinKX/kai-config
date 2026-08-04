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
    out = out.replace(re, () => { hadPII = true; return '[REDACTED]'; });
  }
  return { text: out, hadPII };
}

export function isExcludedTopic(text, cfg) {
  return cfg.topics.some(re => re.test(text));
}
