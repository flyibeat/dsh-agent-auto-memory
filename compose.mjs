/**
 * Mechanical composition rules for background memory writes.
 *
 * Mirrors agent-auto-memory/scripts/append_memory.py and _index_io.py:
 * entry rendering, newest-first topic insertion, topic index rows, keyword
 * validation, duplicate suppression, and budget limits. Both sides must stay
 * behaviourally aligned; change them together.
 */

export const KEYWORD_MAX_ITEMS = 10
export const KEYWORD_MAX_BYTES = 400
export const DUP_THRESHOLD = 0.55
export const TOPIC_INDEX_HEADING = '## 主题索引'

const STOP = new Set((
  '的 了 和 是 在 与 及 对 把 被 为 以 于 其 这 那 个 我 你 他 她 它 们 ' +
  'a an the of to in on for and or is are be with by it this that'
).split(' '))

const INDEX_HEADING_LINE = /^##\s+(?:\d+(?:\.\d+)*[.、]?\s*)?主题索引(?:[（(][^）)]*[）)])?\s*$/
const INDEX_ROW_LINE = /^\|\s*([^|]+?)\s*\|\s*\x60([^\x60]+)\x60\s*\|\s*([^|]*?)\s*\|\s*$/
const H2_LINE = /^##\s+(.+?)\s*$/
const H2_ANY = /^##\s+/

/** Split keyword text on Chinese/ASCII separators. */
export function splitKeywords(value) {
  return String(value || '').split(/[、,，]/).map((s) => s.trim()).filter(Boolean)
}

/** Deduplicate keywords case-insensitively, render with 、. */
export function normalizeKeywords(value) {
  const seen = new Set()
  const out = []
  for (const item of splitKeywords(value)) {
    const key = item.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return { normalized: out.join('、'), items: out }
}

/** Whitespace-free, case-folded form used for verbatim keyword matching. */
export function searchForm(value) {
  return String(value || '').replace(/\s+/g, '').toLowerCase()
}

/** Keywords absent from the target text (empty array means all present). */
export function missingKeywords(value, targetText) {
  const content = searchForm(targetText)
  return splitKeywords(value).filter((item) => !content.includes(searchForm(item)))
}

/** Validate one index keyword cell; throws with a human-readable reason. */
export function validateKeywords(value) {
  const { normalized, items } = normalizeKeywords(value)
  if (!items.length) throw new Error('索引关键词不能为空')
  const bad = items.filter((item) => item.includes('|') || item.includes('\x60') || item.includes('\n') || item.includes('\r'))
  if (bad.length) throw new Error('索引关键词含表格破坏符号：' + bad.join('、'))
  if (items.length > KEYWORD_MAX_ITEMS) {
    throw new Error('索引关键词有 ' + items.length + ' 个，超过上限 ' + KEYWORD_MAX_ITEMS)
  }
  const bytes = Buffer.byteLength(normalized, 'utf8')
  if (bytes > KEYWORD_MAX_BYTES) throw new Error('索引关键词共 ' + bytes + ' 字节，超过上限 ' + KEYWORD_MAX_BYTES)
  return { normalized, items, bytes }
}

/** Derive 2-24 char candidate words from topic headings and bold phrases. */
export function keywordsFromTopic(targetText, limit = 8) {
  const body = String(targetText || '')
  const content = searchForm(body)
  const candidates = []
  for (const line of body.split('\n')) {
    const m = H2_LINE.exec(line)
    if (!m) continue
    let h = m[1].trim()
    h = h.replace(/^[（(][一二三四五六七八九十0-9]+[）)]\s*/, '')
    h = h.replace(/^[一二三四五六七八九十]+、\s*/, '')
    h = h.replace(/[（(]\d{4}-[^）)]*[）)]/, '')
    h = h.replace(/[（(][一二三四五六七八九十0-9]+[）)]\s*$/, '')
    if (h.trim()) candidates.push(h.trim())
  }
  for (const m of body.matchAll(/\*\*([^*]{2,24})\*\*/g)) candidates.push(m[1].trim())
  const items = []
  const seen = new Set()
  for (const raw of candidates) {
    const k = raw.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*]/g, '').trim()
    if (!k || k.length < 2 || k.length > 24) continue
    if (k.includes('|') || k.includes('\x60') || k.includes('\n') || k.includes('\r')) continue
    const key = searchForm(k)
    if (!key || seen.has(key) || !content.includes(key)) continue
    seen.add(key)
    items.push(k)
    if (items.length >= limit) break
  }
  while (items.length && Buffer.byteLength(items.join('、'), 'utf8') > KEYWORD_MAX_BYTES) items.pop()
  return { normalized: items.join('、'), items }
}

/** Render one topic entry (newest-first style). */
export function buildEntry(title, body, tags, when) {
  const t = String(title || '').trim()
  const suffix = when && !t.includes(when) ? '（' + when + '）' : ''
  const lines = ['## ' + t + suffix]
  const text = String(body || '').trim()
  if (text) {
    lines.push('')
    for (const line of text.split('\n')) lines.push(line.replace(/[ \t]+$/, ''))
  }
  const tagList = String(tags || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (tagList.length) lines.push('', tagList.map((s) => '\x60' + s + '\x60').join(' '))
  return lines.join('\n').replace(/[ \t\r\n]+$/, '') + '\n'
}

/** Split a topic body into {title, body} entries on level-2 headings. */
export function splitEntries(text) {
  const lines = String(text || '').split('\n')
  const marks = []
  for (let i = 0; i < lines.length; i++) {
    const m = H2_LINE.exec(lines[i])
    if (m) marks.push({ index: i, title: m[1] })
  }
  const out = []
  for (let i = 0; i < marks.length; i++) {
    const end = i + 1 < marks.length ? marks[i + 1].index : lines.length
    out.push({ title: marks[i].title, body: lines.slice(marks[i].index + 1, end).join('\n').trim() })
  }
  return out
}

/** Insert rendered blocks before the first level-2 heading (or at the end). */
export function insertTopicBlocks(text, blocks) {
  const lines = String(text || '').split('\n')
  let pos = lines.length
  for (let i = 0; i < lines.length; i++) if (H2_ANY.test(lines[i])) { pos = i; break }
  const head = lines.slice(0, pos).join('\n').replace(/[ \t\r\n]+$/, '')
  const tail = lines.slice(pos).join('\n').replace(/^\n+/, '')
  let out = head + '\n\n' + blocks.map((b) => b.replace(/[ \t\r\n]+$/, '')).join('\n\n') + '\n'
  if (tail) out += '\n' + tail
  return out
}

/** Empty topic skeleton used when the target file does not exist yet. */
export function topicSkeleton(label, scope) {
  const where = scope === 'project'
    ? '项目级主题长文（只对本项目树成立）'
    : '个人级跨项目主题长文'
  return '# ' + label + '\n\n> ' + where + '；按需定向读取，不参与每轮自动注入。新增条目使用二级标题，最新在前。\n'
}

/** Token set used for duplicate suppression (CJK bigrams plus latin words). */
function tokens(value) {
  const text = String(value || '').toLowerCase()
  const out = new Set()
  for (const m of text.matchAll(/[a-z0-9_./\\-]{2,}/g)) out.add(m[0])
  for (const m of text.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0]
    if (run.length === 1) out.add(run)
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2))
  }
  for (const item of Array.from(out)) if (STOP.has(item)) out.delete(item)
  return out
}

export function similarity(left, right) {
  const a = tokens(left)
  const b = tokens(right)
  if (!a.size || !b.size) return 0
  let overlap = 0
  for (const item of a) if (b.has(item)) overlap++
  return overlap / (a.size + b.size - overlap)
}

/** Compose one topic write; returns the full next text or a no-op verdict. */
export function composeTopic(options) {
  const { existingText, entries, scope = 'personal', topicLabel, when, allowSimilar = false, limits } = options
  const text = existingText && existingText.length ? existingText : topicSkeleton(topicLabel, scope)
  const prior = splitEntries(text)
  const planned = []
  const skipped = []
  for (const entry of entries) {
    const probe = entry.title + '\n' + (entry.body || '')
    let best = ''
    let score = 0
    for (const old of prior) {
      const value = Math.max(similarity(probe, old.title + '\n' + old.body), similarity(entry.title, old.title))
      if (value > score) { best = old.title; score = value }
    }
    if (score >= DUP_THRESHOLD && !allowSimilar) {
      skipped.push({ title: entry.title, similarTo: best, score })
      continue
    }
    planned.push(entry)
    prior.push({ title: entry.title, body: entry.body || '' })
  }
  if (!planned.length) return { changed: false, reason: 'no-new', text, skipped }
  if (prior.length > limits.entries) throw new Error('主题长文已有 ' + prior.length + ' 条，超过条目上限 ' + limits.entries)
  const next = insertTopicBlocks(text, planned.map((e) => buildEntry(e.title, e.body, e.tags, when)))
  if (Buffer.byteLength(next, 'utf8') > limits.bytes) throw new Error('主题长文超预算，未写盘')
  return { changed: true, text: next, planned, skipped }
}

const INDEX_HEADING_NONGLobal = INDEX_HEADING_LINE

/** Locate topic-index sections as line ranges. */
export function indexSections(text) {
  const lines = String(text || '').split('\n')
  const out = []
  for (let i = 0; i < lines.length; i++) {
    if (!INDEX_HEADING_NONGLobal.test(lines[i])) continue
    let end = lines.length
    for (let j = i + 1; j < lines.length; j++) if (H2_ANY.test(lines[j])) { end = j; break }
    out.push({ start: i, end, content: lines.slice(i + 1, end).join('\n') })
    i = end - 1
  }
  return out
}

export function parseIndexRows(text) {
  const rows = []
  for (const section of indexSections(text)) {
    for (const line of section.content.split('\n')) {
      const m = INDEX_ROW_LINE.exec(line)
      if (!m) continue
      rows.push({ label: m[1].trim(), path: m[2].trim(), keywords: m[3].trim(), items: splitKeywords(m[3]) })
    }
  }
  return rows
}

function rowMatches(rowPath, prefix, filename) {
  const row = String(rowPath || '').replace(/\\/g, '/').replace(/[\/]$/, '')
  let expected = String(prefix || '') + filename
  if (expected.startsWith('./')) expected = expected.slice(2)
  return row === expected || row.endsWith('/' + expected)
}

/** Add exactly one topic row to the root index; idempotent. */
export function ensureIndex(rootText, label, filename, keywords, prefix = 'topics/') {
  const sections = indexSections(rootText)
  if (sections.length > 1) throw new Error('发现多个主题索引段；先合并再写入')
  for (const row of parseIndexRows(rootText)) {
    if (rowMatches(row.path, prefix, filename)) return { text: rootText, changed: false }
  }
  const cleanLabel = String(label || '').trim()
  if (!cleanLabel || cleanLabel.includes('|') || cleanLabel.includes('\n')) throw new Error('主题名不合法')
  const { normalized } = validateKeywords(keywords || cleanLabel)
  const row = '| ' + cleanLabel + ' | \x60' + String(prefix) + filename + '\x60 | ' + normalized + ' |'
  if (!sections.length) {
    const tail = String(rootText || '').replace(/[ \t\r\n]+$/, '')
    return { text: tail + '\n\n' + TOPIC_INDEX_HEADING + '\n\n| 主题 | 文件 | 关键词 |\n|---|---|---|\n' + row + '\n', changed: true }
  }
  const lines = String(rootText || '').split('\n')
  const section = sections[0]
  const hasSeparator = section.content.split('\n').some((line) => /^\|\s*-{3,}/.test(line))
  if (!hasSeparator) {
    lines.splice(section.start + 1, 0, '', '| 主题 | 文件 | 关键词 |', '|---|---|---|', row)
  } else {
    let insertAt = section.end
    for (let i = section.start + 1; i < section.end; i++) {
      if (INDEX_ROW_LINE.test(lines[i])) insertAt = i + 1
      else if (/^\|\s*-{3,}/.test(lines[i])) insertAt = i + 1
    }
    lines.splice(insertAt, 0, row)
  }
  return { text: lines.join('\n'), changed: true }
}

/** Budget source line: mem-budget root-kb=.. longdoc-kb=.. longdoc-entries=.. */
export function parseBudget(rootText) {
  const text = String(rootText || '')
  const match = text.match(/mem-budget([^\n\r]*)/)
  const limits = { rootKb: 30, longdocKb: 50, longdocEntries: 40 }
  if (!match) return limits
  for (const kv of match[1].matchAll(/([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(\d+)/g)) {
    const key = kv[1].toLowerCase()
    if (key === 'root-kb') limits.rootKb = Number(kv[2])
    if (key === 'longdoc-kb') limits.longdocKb = Number(kv[2])
    if (key === 'longdoc-entries') limits.longdocEntries = Number(kv[2])
  }
  return limits
}
