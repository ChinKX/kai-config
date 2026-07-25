import { mkdirSync, copyFileSync, writeFileSync, renameSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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

export function applyProposal(memoryDir, p) {
  if (p.kind === 'rule') throw new Error('rule-kind changes are staged as a diff only; not auto-written');
  const backup = backupIndex(memoryDir);
  const target = join(memoryDir, p.target);
  if (p.verdict === 'DELETE') {
    const arch = join(memoryDir, 'archive');
    mkdirSync(arch, { recursive: true });
    const body = existsSync(target) ? readFileSync(target, 'utf8') : '';
    atomicWrite(join(arch, p.target), `<!-- expired: ${new Date().toISOString?.() ?? 'n/a'} -->\n${body}`);
  } else {
    atomicWrite(target, `---\nname: ${p.target.replace(/\.md$/, '')}\ntype: ${p.kind}\n---\n\n${p.proposed}\n`);
  }
  return { backup };
}
