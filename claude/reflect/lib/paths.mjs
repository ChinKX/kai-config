import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const slugify = (p) => p.replace(/[/.]/g, '-');

const defaultRun = (cwd) => execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });

export function memoryDirFor(cwd, { run = defaultRun } = {}) {
  const root = run(cwd).trim();
  return join(homedir(), '.claude', 'projects', slugify(root), 'memory');
}
