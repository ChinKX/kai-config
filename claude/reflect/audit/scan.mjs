import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';

const AXES = ['generality', 'relevance', 'currency', 'nonRedundancy', 'frequency', 'specificity'];

export function scoreMemory(mem, ctx = {}) {
  const total = AXES.reduce((s, a) => s + (mem.axes[a] ?? 0), 0);
  let verdict;
  if (total >= 9) verdict = 'KEEP';
  else if (total >= 5) verdict = 'REVISE_MERGE';
  else verdict = 'DROP';
  if (ctx.contradicted === true) verdict = 'DROP';   // currency override
  return { total, verdict };
}

export function recallCount(memBodyTerms, transcriptIndex) {
  // transcriptIndex: Map<term, Set<sessionId>>; count sessions containing the rarest term
  if (!memBodyTerms.length) return 0;
  const rarest = memBodyTerms
    .map(t => ({ t, n: (transcriptIndex.get(t)?.size) ?? 0 }))
    .sort((a, b) => a.n - b.n)[0];
  return rarest.n;
}

const WORD_RE = /[a-z]+/g;
const DAY_MS = 86400000;

function tokenize(text) {
  return (text.toLowerCase().match(WORD_RE)) || [];
}

function distinctiveTokens(text) {
  return tokenize(text).filter(w => w.length >= 7);
}

// --- topic file enumeration -------------------------------------------------

function listTopicFiles(memoryDir) {
  if (!existsSync(memoryDir)) return [];
  return readdirSync(memoryDir, { withFileTypes: true })
    .filter(d => d.isFile() && d.name.endsWith('.md') && d.name !== 'MEMORY.md')
    .map(d => d.name)
    .sort();
}

// --- distinctive terms (rarity across the other memory files) --------------

function computeDistinctiveTerms(fileTexts) {
  const perFileTerms = new Map();
  const docFreq = new Map();
  for (const [file, text] of fileTexts) {
    const set = new Set(distinctiveTokens(text));
    perFileTerms.set(file, set);
    for (const t of set) docFreq.set(t, (docFreq.get(t) ?? 0) + 1);
  }
  const result = new Map();
  for (const [file, set] of perFileTerms) {
    const ranked = [...set]
      .map(t => ({ t, df: docFreq.get(t) }))
      .sort((a, b) => a.df - b.df || a.t.localeCompare(b.t))
      .slice(0, 5)
      .map(s => s.t);
    result.set(file, ranked);
  }
  return result;
}

// --- transcript index (with path+mtime+size cache) --------------------------

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter(b => b.type === 'text').map(b => b.text).join(' ');
  return '';
}

function buildFileTermMap(filePath) {
  const text = readFileSync(filePath, 'utf8');
  const terms = new Map(); // term -> Set<sessionId>
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    const sessionId = rec.sessionId ?? rec.session_id ?? basename(filePath);
    const bodyText = extractText(rec.message?.content);
    if (!bodyText) continue;
    for (const term of tokenize(bodyText)) {
      if (!terms.has(term)) terms.set(term, new Set());
      terms.get(term).add(sessionId);
    }
  }
  const plain = {};
  for (const [term, sessions] of terms) plain[term] = [...sessions];
  return plain;
}

function cachePath(memoryDir) {
  return join(memoryDir, '.reflect', 'cache', 'recall.json');
}

function loadCache(memoryDir) {
  const p = cachePath(memoryDir);
  if (!existsSync(p)) return {};
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return {}; }
}

function saveCache(memoryDir, cache) {
  const dir = join(memoryDir, '.reflect', 'cache');
  mkdirSync(dir, { recursive: true });
  writeFileSync(cachePath(memoryDir), JSON.stringify(cache));
}

function listJsonlFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter(d => d.isFile() && d.name.endsWith('.jsonl'))
    .map(d => join(dir, d.name));
}

function buildTranscriptIndex(transcriptDirs, memoryDir) {
  const index = new Map(); // term -> Set<sessionId>
  if (!transcriptDirs.length) return index;
  const oldCache = loadCache(memoryDir);
  const newCache = {};
  for (const dir of transcriptDirs) {
    for (const file of listJsonlFiles(dir)) {
      const st = statSync(file);
      const key = `${file}:${st.mtimeMs}:${st.size}`;
      const plain = oldCache[key] ?? buildFileTermMap(file);
      newCache[key] = plain;
      for (const [term, sessions] of Object.entries(plain)) {
        if (!index.has(term)) index.set(term, new Set());
        for (const s of sessions) index.get(term).add(s);
      }
    }
  }
  saveCache(memoryDir, newCache);
  return index;
}

// --- MEMORY.md index consistency --------------------------------------------

function parseReferencedFiles(memoryDir) {
  const p = join(memoryDir, 'MEMORY.md');
  if (!existsSync(p)) return new Set();
  const text = readFileSync(p, 'utf8');
  const matches = text.match(/[\w.\-/]+\.md/g) || [];
  return new Set(matches.map(m => basename(m)).filter(m => m !== 'MEMORY.md'));
}

// --- gather() ----------------------------------------------------------------

export function gather(memoryDir, { transcriptDirs = [], now = Date.now() } = {}) {
  const topicFiles = listTopicFiles(memoryDir);
  const fileTexts = new Map(topicFiles.map(f => [f, readFileSync(join(memoryDir, f), 'utf8')]));
  const distinctiveMap = computeDistinctiveTerms(fileTexts);
  const transcriptIndex = buildTranscriptIndex(transcriptDirs, memoryDir);

  const memories = topicFiles.map(f => {
    const st = statSync(join(memoryDir, f));
    const ageDays = Math.floor(Math.max(0, now - st.mtimeMs) / DAY_MS);
    const distinctiveTerms = distinctiveMap.get(f) ?? [];
    const recall = recallCount(distinctiveTerms, transcriptIndex);
    return { file: f, bytes: st.size, ageDays, recall, distinctiveTerms };
  });

  const referenced = parseReferencedFiles(memoryDir);
  const topicSet = new Set(topicFiles);
  const missingFromIndex = topicFiles.filter(f => !referenced.has(f));
  const danglingIndex = [...referenced].filter(f => !topicSet.has(f));

  return { memories, index: { missingFromIndex, danglingIndex } };
}
