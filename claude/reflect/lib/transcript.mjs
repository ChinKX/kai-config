const MESSAGE_TYPES = new Set(['user', 'assistant', 'system']);
const EDIT_RE = /edit|write|str_replace|multiedit/i;

function blocksToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b.type === 'text').map(b => b.text).join('\n');
}

export function parseTranscript(jsonlText) {
  const messages = [];
  let editCount = 0;
  for (const line of jsonlText.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!MESSAGE_TYPES.has(rec.type) || rec.isSidechain === true) continue;
    const content = rec.message?.content;
    if (Array.isArray(content)) {
      for (const b of content) {
        if (b.type === 'tool_use' && EDIT_RE.test(b.name || '')) editCount++;
      }
    }
    const text = blocksToText(content);
    if (text || rec.type !== 'system') messages.push({ role: rec.message?.role || rec.type, text });
  }
  return { messages, editCount, turnCount: messages.length };
}
