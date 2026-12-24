// lib/memory-index.mjs — reading MEMORY.md index lines.
//
// Both the applier (does this line already point at my target?) and the audit
// (which files does the index reference?) ask the same question, so they share
// one answer. Matching whole *.md references rather than substrings is what
// keeps `git.md` from colliding with `legacy-git.md`.
import { basename } from 'node:path';

const REF_RE = /[\w.\-/]+\.md/g;

/** Basenames of every *.md path referenced in `text` — a whole index, or one line. */
export const mdRefsIn = (text) => (text.match(REF_RE) ?? []).map((m) => basename(m));

/** Does this index line reference `target` (a bare filename) as a whole reference? */
export const referencesTarget = (line, target) => mdRefsIn(line).includes(target);
