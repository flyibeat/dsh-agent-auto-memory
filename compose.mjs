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
const INDEX_ROW_LINE = /^\|\s*([^|]+?)\s*\|\s*(`?)([^`|]+?)\2\s*\|\s*([^|]*?)\s*\|\s*$/
const LEGACY_LINK = /^- \*\*(.+?)\*\*\s*→\s*`([^`]+)`(?:（(.*)）)?\s*$/
const TOPIC_LINK = /^- `([^`]+)`(?:\s+—\s+(.+?))?\s*$/

export function indexRow(text) {
  const row = INDEX_ROW_LINE.exec(text), old = LEGACY_LINK.exec(text), link = TOPIC_LINK.exec(text)
  const path = (row?.[3] ?? old?.[2] ?? link?.[1] ?? '').trim().replaceAll('\\', '/').replace(/^\.\//, '')
  if (!/^(?:~\/\.agents\/|\.agents\/)?topics\/[^/`<>:\x00-\x1f|?*"]+\.md$/u.test(path) || path.includes('..')) return
  const label = row?.[1]?.trim() || old?.[1]?.trim() || path.split('/').at(-1).slice(0, -3)
  const keywords = (row?.[4] ?? old?.[3] ?? link?.[2] ?? '').trim()
  return { label, path, keywords, items: splitKeywords(keywords) }
}

export function topicLine(path, keywords) {
  return '- `'+path+'`'+(keywords ? ' — '+keywords : '')
}
const H2_LINE = /^##\s+(.+?)\s*$/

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

/** Original-text offsets of headings outside fenced code and HTML comments. */
export function markdownHeadings(text) {
  const headings = [], plain = []
  let fence, inComment = false
  for (const match of text.matchAll(/[^\r\n]*(?:\r\n|[\r\n]|$)/g)) {
    const raw = match[0].replace(/[\r\n]+$/, '')
    const delimiter = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(raw)
    if (fence) {
      if (delimiter && delimiter[1][0] === fence[0] && delimiter[1].length >= fence.length && !delimiter[2].trim()) fence = undefined
      continue
    }
    if (!inComment && delimiter) { fence = delimiter[1]; continue }
    let line = raw
    if (inComment) {
      const end = line.indexOf('-->')
      if (end < 0) continue
      inComment = false
      // The comment's opening content is not a structural heading.
      continue
    }
    line = line.replace(/<!--.*?-->/g, '')
    const comment = line.indexOf('<!--')
    if (comment >= 0) { inComment = true; line = line.slice(0, comment) }
    const heading = /^(#{1,6})[ \t]+(.+?)\s*$/.exec(line)
    if (heading) headings.push({ offset: match.index, level: heading[1].length, title: heading[2], raw })
    if (!inComment && line === raw) plain.push(match.index)
  }
  return { headings, plain, balanced: !fence && !inComment }
}

export function topicBlocks(text) {
  const { headings, balanced } = markdownHeadings(text)
  const starts = headings.filter(h => h.level === 2)
  const first = starts[0]?.offset ?? text.length
  const blocks = starts.map((h, i) => ({ ...h, text: text.slice(h.offset, starts[i + 1]?.offset ?? text.length) }))
  return { prefix: text.slice(0, first), blocks, balanced: balanced && !headings.some(h => h.level === 1 && h.offset > first) }
}

export function splitEntries(text) {
  return topicBlocks(String(text || '')).blocks.map(b => ({ title: b.title, body: b.text.slice(b.raw.length).trim() }))
}

export function lineEnding(text) { return text.match(/\r\n|\n/)?.[0] || '\n' }

/** Insert rendered blocks without rewriting existing bytes or mixing line endings. */
export function insertTopicBlocks(text, blocks) {
  const { prefix, balanced } = topicBlocks(text)
  if (!balanced) throw new Error('cannot append to an ambiguous Markdown topic')
  const eol = lineEnding(text)
  const gap = !prefix || prefix.endsWith(eol + eol) ? '' : prefix.endsWith(eol) ? eol : eol + eol
  const additions = blocks.map(b => b.replace(/[ \t\r\n]+$/, '').replace(/\r?\n/g, eol)).join(eol + eol)
  return prefix + gap + additions + eol + (prefix.length < text.length ? eol + text.slice(prefix.length) : '')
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
  const next = insertTopicBlocks(text, planned.map((e) => buildEntry(e.title, e.body, e.tags, when)))
  if (limits && topicBlocks(next).blocks.length > limits.entries) throw new Error('主题长文超过条目上限 ' + limits.entries)
  if (limits && Buffer.byteLength(next, 'utf8') > limits.bytes) throw new Error('主题长文超预算，未写盘')
  return { changed: true, text: next, planned, skipped }
}

const INDEX_HEADING_NONGLobal = INDEX_HEADING_LINE

/** Locate topic-index sections as line ranges, ignoring example tables inside code. */
export function indexSections(text) {
  const source = String(text || '')
  const lines = source.split('\n')
  const starts = []
  let offset = 0
  for (const line of lines) { starts.push(offset); offset += line.length + 1 }
  const scan = markdownHeadings(source)
  const visible = new Set(scan.plain)
  const positions = scan.headings.filter(h => h.level <= 2)
  return positions.flatMap((heading, i) => {
    if (!INDEX_HEADING_NONGLobal.test(heading.raw)) return []
    const start = starts.indexOf(heading.offset)
    if (start < 0) return []
    const end = positions[i + 1] ? starts.indexOf(positions[i + 1].offset) : lines.length
    if (end <= start) return []
    const rowLines = []
    for (let j = start + 1; j < end; j++) if (visible.has(starts[j])) rowLines.push({ index: j, text: lines[j] })
    return [{ start, end, at: starts[start + 1] ?? source.length, rowLines, content: rowLines.map(row => row.text).join('\n') }]
  })
}

export function parseIndexRows(text) {
  return indexSections(text).flatMap(section => section.rowLines.map(row => indexRow(row.text)).filter(Boolean))
}

function rowMatches(rowPath, prefix, filename) {
  const row = String(rowPath || '').replace(/\\/g, '/').replace(/[\/]$/, '')
  let expected = String(prefix || '') + filename
  if (expected.startsWith('./')) expected = expected.slice(2)
  return row === expected || (prefix === 'topics/' && row === '~/.agents/' + expected)
}

/** Add exactly one topic row and preserve all other text and its original separators. */
export function ensureIndex(rootText, label, filename, keywords, prefix = 'topics/') {
  const source = String(rootText || '')
  const eol = lineEnding(source)
  const sections = indexSections(source)
  if (sections.length > 1) throw new Error('发现多个主题索引段；先合并再写入')
  if (parseIndexRows(source).some(row => rowMatches(row.path, prefix, filename))) return { text: source, changed: false }
  const cleanLabel = String(label || '').trim()
  if (!cleanLabel || /[|\r\n]/.test(cleanLabel)) throw new Error('主题名不合法')
  const { normalized } = validateKeywords(keywords || cleanLabel)
  const row = topicLine(String(prefix) + filename, normalized)
  if (!indexRow(row) || Buffer.byteLength(row, 'utf8') > KEYWORD_MAX_BYTES) throw new Error('非法索引路径或过长的索引行')
  if (!sections.length) {
    const pad = !source || source.endsWith(eol + eol) ? '' : source.endsWith(eol) ? eol : eol + eol
    return { text: source + pad + TOPIC_INDEX_HEADING + eol + eol + row + eol, changed: true }
  }
  const section = sections[0]
  const head = source.slice(0, section.at)
  return { text: head + (head.endsWith('\n') ? '' : eol) + row + eol + source.slice(section.at), changed: true }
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
