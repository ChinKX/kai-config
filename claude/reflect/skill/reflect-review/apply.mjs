import { mkdirSync, copyFileSync, writeFileSync, renameSync, existsSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { referencesTarget } from '../../lib/memory-index.mjs';

// A target must be a bare *.md filename. Forbidding separators outright means
// join() below cannot escape the memory dir, so this replaces the old
// basename()/'..' pair with a single stronger check.
const TARGET_RE = /^[A-Za-z0-9._-]+\.md$/;

function backupIndex(memoryDir) {
  const idx = join(memoryDir, 'MEMORY.md');
  if (!existsSync(idx)) return null;
  const dir = join(memoryDir, '.reflect', 'backups');
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, `MEMORY.md.${process.hrtime.bigint()}`);
  copyFileSync(idx, dest);
  return dest;
}

function atomicWrite(path, content) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

/**
 * Minimal MEMORY.md index maintenance (spec §12/§16.2). Not a 200-line-budget
 * rewrite — that's a documented fast-follow. Just keeps the index in sync
 * with which topic files exist: add a reference line on ADD/UPDATE if one
 * isn't already present, remove it on DELETE.
 */
function updateIndex(memoryDir, target, { remove } = {}) {
  const idxPath = join(memoryDir, 'MEMORY.md');
  const exists = existsSync(idxPath);

  if (remove) {
    if (!exists) return; // nothing indexed, nothing to remove
    const lines = readFileSync(idxPath, 'utf8').split('\n');
    const next = lines.filter((line) => !referencesTarget(line, target));
    atomicWrite(idxPath, next.join('\n'));
    return;
  }

  const current = exists ? readFileSync(idxPath, 'utf8') : '## Index\n';
  const lines = current.split('\n');
  const alreadyIndexed = lines.some((line) => referencesTarget(line, target));
  if (alreadyIndexed) return;
  const withoutTrailingBlank = current.replace(/\n+$/, '\n');
  atomicWrite(idxPath, `${withoutTrailingBlank}- ${target}\n`);
}

export function applyProposal(memoryDir, p) {
  if (p.kind === 'rule') throw new Error('rule-kind changes are staged as a diff only; not auto-written');
  if (typeof p.target !== 'string' || !TARGET_RE.test(p.target) || p.target === 'MEMORY.md') {
    throw new Error(`invalid target: must be a bare *.md filename within the memory dir, and not the MEMORY.md index itself (got ${JSON.stringify(p.target)})`);
  }
  const backup = backupIndex(memoryDir);
  const target = join(memoryDir, p.target);
  if (p.verdict === 'DELETE') {
    const arch = join(memoryDir, 'archive');
    mkdirSync(arch, { recursive: true });
    const body = existsSync(target) ? readFileSync(target, 'utf8') : '';
    atomicWrite(join(arch, p.target), `<!-- expired: ${new Date().toISOString()} -->\n${body}`);
    if (existsSync(target)) unlinkSync(target);
    updateIndex(memoryDir, p.target, { remove: true });
  } else {
    atomicWrite(target, `---\nname: ${p.target.replace(/\.md$/, '')}\ntype: ${p.kind}\n---\n\n${p.proposed}\n`);
    updateIndex(memoryDir, p.target);
  }
  return { backup };
}
