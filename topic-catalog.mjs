/** The root is a bounded view. Catalogs contain paths, aliases and signals, never topic bodies. */
import { indexRow, indexSections, lineEnding, markdownHeadings, topicLine } from './compose.mjs'

const DAY = 86400000
const MARK = '<!-- amem:index-v2 -->'
const HINT = '> 低频主题也可用 search_memory_topics 按词查找；仅按需打开命中的主题。'
const MAX_PAGE = 384 * 1024
const distinct = list => [...new Set(list.filter(Boolean))]
const fold = path => path.replace(/^~\/\.agents\//, '').toLowerCase()
const invalid = code => { throw Object.assign(new Error(code), { code }) }
const bytes = s => Buffer.byteLength(s, 'utf8')
export const catalogPath = (scope, name) => (scope === 'project' ? '.agents/' : '') + '.amem-index/' + name
export const internalPath = path => /^(?:\.agents\/)?\.amem-index\//.test(path)
const pageName = (scope, i) => catalogPath(scope, 'page-' + i + '.json')
const sectionHeader = /^\|\s*主题\s*\|\s*文件\s*\|\s*关键词\s*\|\s*$/
const separator = /^\|(?:\s*:?-{3,}:?\s*\|){3}\s*$/

function sectionOf(text) {
  const sections = indexSections(text)
  if (sections.length > 1 || !markdownHeadings(text).balanced) invalid('ambiguous-index')
  const section = sections[0]
  const remove = new Set(), rows = []
  const lines = section?.rowLines || []
  for (const [i, line] of lines.entries()) {
    const s = line.text.trimEnd()
    const row = indexRow(s)
    if (row) { rows.push(row); remove.add(line.index) }
    if (s === HINT) remove.add(line.index)
    if (sectionHeader.test(s) && separator.test(lines[i+1]?.text) && indexRow(lines[i+2]?.text || '')) {
      remove.add(line.index); remove.add(lines[i+1].index)
    }
  }
  return { section, rows, remove }
}

function merge(rows, candidate) {
  if (!candidate.path || (candidate.items || []).some(term=>/[\r\n]/.test(term))) invalid('ambiguous-index')
  const k = fold(candidate.path)
  const old = rows.get(k)
  if (old && old.path.replace(/^~\/\.agents\//, '') !== candidate.path.replace(/^~\/\.agents\//, '')) invalid('ambiguous-index')
  const row = old || { path: candidate.path, label: candidate.label, aliases: [], items: [] }
  if (candidate.label !== row.label && candidate.label !== candidate.path.split('/').at(-1).slice(0,-3)) {
    row.aliases = distinct([...row.aliases, candidate.label])
  }
  row.items = distinct([...row.items, ...candidate.items])
  rows.set(k, row)
  return row
}

export async function openCatalog(read, scope, text) {
  const { rows: initial } = sectionOf(text)
  const rows = new Map(), placement = new Map()
  let pages = 0, hotLimit
  for (;;) {
    const raw = (await read(pageName(scope, pages))).content
    if (raw == null) {
      if (pages || text.includes(MARK)) invalid('catalog-unavailable')
      break
    }
    let page
    try { page = JSON.parse(raw) } catch { invalid('catalog-unavailable') }
    if (page?.version !== 2 || page.number !== pages || !Array.isArray(page.rows) || typeof page.more !== 'boolean') invalid('catalog-unavailable')
    if (pages === 0 && Number.isSafeInteger(page.hotLimit) && page.hotLimit > 0) hotLimit = page.hotLimit
    for (const row of page.rows) {
      if (typeof row?.path !== 'string' || indexRow(topicLine(row.path, ''))?.path !== row.path ||
          ![row.label, ...[row.items, row.aliases].flat()].every(x => typeof x === 'string' && !/[\r\n]/.test(x)) ||
          !Array.isArray(row.items) || !Array.isArray(row.aliases) || rows.has(fold(row.path))) invalid('catalog-unavailable')
      if (row.verified != null && (!Array.isArray(row.verified) || !row.verified.every(word=>row.items.includes(word)))) invalid('catalog-unavailable')
      if (['used','updated','hiddenAt','hits'].some(k => row[k] != null && (!Number.isFinite(row[k]) || row[k] < 0))) invalid('catalog-unavailable')
      rows.set(fold(row.path), row)
      placement.set(fold(row.path),pages)
    }
    pages++
    if (!page.more) break
  }
  for (const row of initial) merge(rows, row)
  return { rows, pages, scope, initial, placement, hotLimit, original: text }
}

export function catalogEntry(cat, path) { return cat.rows.get(fold(path)) }
export function upsertTopic(cat, path, label, items, refresh = false, now = Date.now()) {
  if (indexRow(topicLine(path,''))?.path !== path) invalid('ambiguous-index')
  const old = catalogEntry(cat, path)
  if (old?.hiddenAt) invalid('topic-isolated')
  if (old && refresh) { old.items = []; delete old.verified }
  const row = merge(cat.rows, { path, label, items: old && !refresh ? [] : items })
  row.updated = now
}

function strength(row, now) {
  return (row.hits || 0) * 2 ** (-Math.max(0, now - (row.used || now)) / (30 * DAY))
}
const pinned = row => row.pin || /(?:-主\.md|规则|偏好|铁律|勿删|保留|安全边界|政策|主索引)/.test([row.path,row.label,...row.aliases,...row.items].join(' '))
function rank(rows, now) {
  return [...rows].filter(r => !r.hiddenAt).sort((a,b) => Number(!!pinned(b)) - Number(!!pinned(a)) ||
    strength(b,now) - strength(a,now) || (b.used || 0) - (a.used || 0) || (b.updated || 0) - (a.updated || 0))
}

export function recordUse(row, now) {
  if (!row || row.hiddenAt) return
  row.hits = Math.min(100, strength(row, now) + 1)
  row.used = now
}

// Preserve all original words in the catalog. Only the view is shortened.
export function brief(row) {
  const terms = distinct(row.verified ?? row.items).filter(t => !/[|`\r\n]/.test(t))
  const score = t => Number(t.length <= 24) + Number(/[A-Za-z0-9]/.test(t)) + Number(!row.path.includes(t))
  const kept = []
  for (const word of terms.sort((a,b) => score(b) - score(a))) {
    if (kept.length === 6) break
    if (bytes(topicLine(row.path, [...kept, word].join('、'))) <= 400) kept.push(word)
  }
  return kept.join('、')
}

function render(text, inserted) {
  const eol = lineEnding(text), { section, remove } = sectionOf(text)
  if (!section) return text + (text && !text.endsWith(eol) ? eol : '') + '## 主题索引' + eol + inserted + eol
  const lines = text.split('\n')
  const marks = lines.flatMap((s,i) => s.trimEnd() === MARK ? [i] : [])
  if (marks.length > 1 || marks.some(i => i <= section.start || i >= section.end)) invalid('ambiguous-index')
  for (const i of marks) remove.add(i)
  const offset = section.start + 1
  const head = lines.slice(0,offset).join('\n')
  const rest = lines.slice(offset).filter((_,i) => !remove.has(i+offset)).join('\n')
  return head + (head.endsWith('\r') ? '\n' : eol) + inserted + eol + rest
}

// Keep unchanged pages byte-identical when an earlier page is full and a counter grows.
// Overflow appends to the tail, never slides every later row through the batch journal.
function encodePages(cat, hotLimit) {
  const pages = Array.from({length: Math.max(1,cat.pages)},()=>({size:0, rows:[]}))
  const tail = []
  function place(page, row, size) {
    page.rows.push(row)
    page.size += size
  }
  for (const row of cat.rows.values()) {
    const size = bytes(JSON.stringify(row)) + 1
    if (size > MAX_PAGE) invalid('catalog-row-too-large')
    const page = pages[cat.placement.get(fold(row.path))]
    if (!page || page.size + size > MAX_PAGE) tail.push({row,size})
    else place(page,row,size)
  }
  for (const {row,size} of tail) {
    if (pages.at(-1).size + size > MAX_PAGE) pages.push({size:0,rows:[]})
    place(pages.at(-1),row,size)
  }
  return pages.map(({rows},number) => JSON.stringify({version:2,number,more:number+1 < pages.length,
    ...(number === 0 ? {hotLimit} : {}),rows})+'\n')
}

export async function stageCatalog(edit) {
  const { cat } = edit
  if (!cat.rows.size) return
  const text = await edit.text('AGENTS.md'), eol = lineEnding(text)
  const header = MARK + eol + HINT
  const headroom = edit.limits.root - bytes(render(text, header))
  const hot = new Set(), now = edit.now
  let listing = header, room = headroom
  for (const row of rank(cat.rows.values(), now)) {
    if (hot.size >= edit.hotLimit) break
    const line = topicLine(row.path, brief(row))
    if (bytes(line) > 400 || bytes(eol + line) > room) continue
    listing += eol + line; room -= bytes(eol + line); hot.add(row.path)
  }
  for (const row of cat.rows.values()) {
    // Only previously accessed, idle, unprotected cold entries qualify. No file is removed.
    if (!edit.isolateDays || row.hiddenAt || hot.has(row.path) || !row.used || pinned(row)) continue
    if (edit.scope === 'project' && !row.path.startsWith('.agents/topics/')) continue
    if (now - Math.max(row.used, row.updated || 0) >= edit.isolateDays * DAY) row.hiddenAt = now
  }
  const next = render(text, listing)
  const visible = sectionOf(next).rows
  if (visible.length !== hot.size || visible.some(row => !hot.has(row.path))) invalid('ambiguous-index')
  if (!cat.pages && cat.original) {
    const backup = catalogPath(cat.scope, 'original.md')
    if ((await edit.snapshot(backup)).content !== undefined) invalid('catalog-unavailable')
    await edit.stage(backup, cat.original)
  }
  const pages = encodePages(cat, edit.hotLimit)
  for (const [i, data] of pages.entries()) {
    const file = pageName(cat.scope,i)
    if (i >= cat.pages && (await edit.snapshot(file)).content !== undefined) invalid('catalog-unavailable')
    await edit.stage(file, data)
  }

  await edit.stage('AGENTS.md', next)
}

export function lookup(cat, query, { isolated = false, limit = 12, now = Date.now(), includeHot = false } = {}) {
  const q = String(query || '').trim().toLowerCase()
  const hot = new Set(cat.initial.map(r=>fold(r.path)))
  const found = []
  for (const row of cat.rows.values()) {
    if (Boolean(row.hiddenAt) !== isolated) continue
    let match = 0
    for (const token of [row.path,row.label,...row.aliases,...row.items]) {
      const term = token.trim().toLowerCase()
      if (!term || !q) continue
      if (term === q) match += 20
      else if (term.includes(q) || (includeHot && term.length >= 2 && q.includes(term))) match += 2
    }
    const visible = hot.has(fold(row.path))
    if (q && !match && !(includeHot && visible)) continue
    found.push({ row, tier: isolated ? 'isolated' : visible ? 'hot' : 'cold', match })
  }
  return found.sort((a,b) => b.match-a.match || strength(b.row,now)-strength(a.row,now)).slice(0,limit)
}

// Reconstruct a v1 table from the *current* catalog, not from a stale migration snapshot.
export function legacyView(cat, text) {
  if (!cat.pages) invalid('catalog-unavailable')
  if ([...cat.rows.values()].some(r => r.hiddenAt)) invalid('restore-isolated-first')
  const table = ['| 主题 | 文件 | 关键词 |','|---|---|---|']
  for (const row of cat.rows.values()) {
    const label = row.label.replace(/[|`]/g,' ')
    table.push('| '+label+' | `'+row.path+'` | '+brief(row)+' |')
  }
  const next = render(text, table.join(lineEnding(text)))
  if (sectionOf(next).rows.length !== cat.rows.size) invalid('ambiguous-index')
  return next
}
