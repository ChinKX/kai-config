const MESSAGE_TYPES = new Set(['user', 'assistant', 'system']);
// Anchored: an unanchored match counted TodoWrite as a file edit, letting the
// significance gate pass on sessions that never touched a file.
const EDIT_RE = /^(edit|write|multiedit|notebookedit|str_replace\w*)$/i;

/** Flatten a message `content` field — a bare string, or an array of blocks — to plain text. */
export function blocksToText(content, sep = '\n') {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter(b => b.type === 'text').map(b => b.text).join(sep);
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
    if (Array.isArray(content) && rec.type === 'assistant') {
      for (const b of content) {
        if (b.type === 'tool_use' && EDIT_RE.test(b.name || '')) editCount++;
      }
    }
    const text = blocksToText(content);
    // Only include records with non-empty text content to avoid inflating turnCount with empty tool-result echoes
    if (text) messages.push({ role: rec.message?.role || rec.type, text });
  }
  return { messages, editCount, turnCount: messages.length };
}
