const SKIP_REASONS = new Set(['clear', 'resume']);
const CORRECTION_RE = /\bno,|don't|actually|not\b.*\binstead|wrong\b/i;

export function shouldReflect({ parsed, reason }) {
  if (SKIP_REASONS.has(reason)) return { pass: false, why: `skip reason=${reason}` };
  if (parsed.turnCount < 6) return { pass: false, why: `too short (${parsed.turnCount} turns)` };
  const hasCorrection = parsed.messages.some(m => m.role === 'user' && CORRECTION_RE.test(m.text));
  if (parsed.editCount < 1 && !hasCorrection) return { pass: false, why: 'no edit or correction' };
  return { pass: true, why: `edits=${parsed.editCount} correction=${hasCorrection}` };
}
