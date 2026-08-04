import { shouldReflect } from '../lib/gate.mjs';

export function decide({ env, parsed, reason }) {
  if (env.CLAUDE_REFLECT) return { run: false, why: 'recursion guard' };
  const g = shouldReflect({ parsed, reason });
  return { run: g.pass, why: g.why };
}
