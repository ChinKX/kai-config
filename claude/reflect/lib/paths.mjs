import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const slugify = (p) => p.replace(/[/.]/g, '-');

const defaultRun = (cwd) => execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });

export function memoryDirFor(cwd, { run = defaultRun } = {}) {
  const root = run(cwd).trim();
  return join(homedir(), '.claude', 'projects', slugify(root), 'memory');
}

/**
 * Sorted `.md` filenames directly in the memory dir; `[]` if it is unreadable.
 * `includeIndex` keeps MEMORY.md in the list — the distiller wants it as
 * context, the audit treats it as the index rather than a topic file.
 */
export function listTopicFiles(memoryDir, { includeIndex = false } = {}) {
  let entries;
  try {
    entries = readdirSync(memoryDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((d) => d.isFile() && d.name.endsWith('.md') && (includeIndex || d.name !== 'MEMORY.md'))
    .map((d) => d.name)
    .sort();
}
