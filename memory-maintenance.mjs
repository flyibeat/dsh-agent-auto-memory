/** Local-only, lossless memory budget maintenance. No model reads the files being reorganized. */
import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { withSharedMemoryStore } from './memory-store.mjs'
import { withProjectMemoryStore } from './project-memory-store.mjs'
import { MAX_BATCH_FILES } from './memory-transaction.mjs'
import { composeTopic, ensureIndex, indexSections, keywordsFromTopic, lineEnding, markdownHeadings,
  missingKeywords, parseBudget, parseIndexRows, splitKeywords, topicBlocks, topicSkeleton,
} from './compose.mjs'

const INDEX = 'AGENTS.md'
const TOPICS_PER_PASS = 12
const bytes = text => Buffer.byteLength(text, 'utf8')
const key = text => text.toLowerCase()
const stem = name => name.slice(0, -3)
const fileHash = text => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 12)
const safeLabel = text => text.replace(/[\x60|[\]<>\r\n]/g, '').trim()
const storeFor = scope => scope === 'project' ? withProjectMemoryStore : withSharedMemoryStore
const prefixFor = scope => scope === 'project' ? '.agents/topics/' : 'topics/'
const writesByTurn = new Map()

/** Exact-write tools finish with their requested revision. Maintenance waits for the turn boundary. */
export function noteMemoryWrite(coordinate, scope, root, paths) {
  if (!coordinate.sessionId || !Number.isSafeInteger(coordinate.turn) || !root) return
  const id = JSON.stringify([coordinate.sessionId, coordinate.turn])
  const roots = writesByTurn.get(id) || new Map()
  const key = JSON.stringify([scope, root])
  const existing = roots.get(key)?.targets || []
  roots.set(key, { root, scope, targets: [...new Set([...existing, ...paths])].slice(-64) })
  writesByTurn.set(id, roots)
  if (writesByTurn.size > 64) writesByTurn.delete(writesByTurn.keys().next().value)
}

export function takeMemoryWrites(sessionId, turn) {
  const id = JSON.stringify([sessionId, turn])
  const result = writesByTurn.get(id)
  writesByTurn.delete(id)
  return result ? [...result.values()] : []
}

class BudgetBlocked extends Error {
  constructor(code) { super(code); this.code = code }
}
const block = code => { throw new BudgetBlocked(code) }

function limitsFrom(text) {
  const budget = parseBudget(text)
  if (Object.values(budget).some(n => !Number.isSafeInteger(n) || n < 1 || n > Math.floor(Number.MAX_SAFE_INTEGER / 1024))) block('invalid-budget')
  return { root: budget.rootKb * 1024, topic: budget.longdocKb * 1024, entries: budget.longdocEntries }
}

function assertScope(root, protectedRoot, sharedRoot, scope) {
  const rel = relative(protectedRoot, root)
  if (!rel || (scope === 'project' && !isAbsolute(rel) && rel !== '..' && !/^\.\.[\\/]/.test(rel))) block('protected-root')
  if (scope === 'project' && !relative(sharedRoot, root)) block('scope-overlap')
}

function canonicalTopic(rowPath, prefix) {
  const normalized = rowPath.replaceAll('\\', '/').replace(/^\.\//, '')
  const local = prefix === 'topics/' && normalized.startsWith('~/.agents/') ? normalized.slice('~/.agents/'.length) : normalized
  return local.startsWith(prefix) && /^[^/\\\x60|]+\.md$/u.test(local.slice(prefix.length)) ? local : undefined
}

function budgetedTopic(text, limits) {
  return bytes(text) <= limits.topic && topicBlocks(text).blocks.length <= limits.entries
}

function uniqueBlocks(blocks) {
  const seen = new Set()
  return blocks.filter(({ text }) => {
    if (seen.has(text)) return false
    seen.add(text)
    return true
  })
}

/** Stage all edits in memory. A rejected plan cannot leave an orphan or update a backup. */
function editPlan(store, scope, limits) {
  const snapshots = new Map()
  const changes = new Map()
  const prefix = prefixFor(scope)
  async function snapshot(path) {
    if (!snapshots.has(path)) snapshots.set(path, await store.read(path))
    return snapshots.get(path)
  }
  async function text(path) { return changes.get(path)?.content ?? (await snapshot(path)).content ?? '' }
  async function stage(path, content, createOnly = false) {
    const previous = await snapshot(path)
    if (createOnly && (previous.content !== undefined || changes.has(path))) block('archive-name-conflict')
    if (content === previous.content) changes.delete(path)
    else changes.set(path, { path, content, expectedRevision: previous.expectedRevision })
  }
  return { store, scope, prefix, limits, snapshot, text, stage, changes }
}

function indexedTopics(text, prefix) {
  return parseIndexRows(text).flatMap(row => {
    const p = canonicalTopic(row.path, prefix)
    return p ? [{ ...row, file: p.slice(prefix.length) }] : []
  })
}

function keywordCell(text, preferred, label, room = 220) {
  const headings = markdownHeadings(text).headings.filter(h => h.level === 2 || h.level === 3)
    .map(h => safeLabel(h.title.replace(/[（(]\d{4}-[^）)]*[）)]/g, ''))).filter(s => s.length >= 2 && s.length <= 24)
  const words = [...preferred, ...keywordsFromTopic(text).items, ...headings, label]
  const kept = []
  for (const term of words) {
    if (!term || kept.length >= 10 || /[|\x60\r\n、，,]/.test(term) || missingKeywords(term, text).length ||
        kept.some(word => key(word) === key(term)) || bytes([...kept, term].join('、')) > room) continue
    kept.push(term)
  }
  if (!kept.length) block('no-index-keywords')
  return kept.join('、')
}

/** Keep a legacy row's path/label when refreshing keywords; never update a row outside the real index. */
async function indexTopic(edit, file, label, content, preferred = [], refresh = true) {
  const root = await edit.text(INDEX)
  if (!markdownHeadings(root).balanced || indexSections(root).length > 1) block('ambiguous-index')
  const refs = indexedTopics(root, edit.prefix).filter(row => key(row.file) === key(file))
  if (refs.length > 1) block('ambiguous-index')
  if (refs.length && !refresh) return
  const row = refs[0]
  const display = row?.label || safeLabel(label)
  if (!display) block('no-index-keywords')
  const coordinate = row?.path || edit.prefix + file
  const rowBase = '| ' + display + ' | \x60' + coordinate + '\x60 |  |'
  const terms = keywordCell(content, [...(row?.items || []), ...preferred], safeLabel(label), 400 - bytes(rowBase))
  if (!row) {
    await edit.stage(INDEX, ensureIndex(root, display, file, terms, edit.prefix).text)
    return
  }
  if (row.keywords === terms) return
  const cells = indexSections(root)[0]
  const lines = root.split('\n')
  const matches = []
  for (const line of cells.rowLines) {
    const m = /^\|\s*[^|]+\|\s*\x60([^\x60]+)\x60\s*\|[^|]*\|\s*$/.exec(line.text)
    if (m && key(canonicalTopic(m[1].trim(), edit.prefix) || '') === key(edit.prefix + file)) matches.push(line.index)
  }
  if (matches.length !== 1) block('ambiguous-index')
  const i = matches[0]
  lines[i] = '| ' + display + ' | \x60' + row.path + '\x60 | ' + terms + ' |' + (lines[i].endsWith('\r') ? '\r' : '')
  await edit.stage(INDEX, lines.join('\n'))
}

function addBlock(prefix, addition, eol) {
  const pad = !prefix || prefix.endsWith(eol + eol) ? '' : prefix.endsWith(eol) ? eol : eol + eol
  return prefix + pad + addition + eol + eol
}

function familyOf(file, indexed) {
  const label = stem(file)
  const primary = label.replace(/-续卷-[a-f0-9]{12}$/, '')
  return indexed.filter(row => row.file.endsWith('-主.md')).map(row => row.file.slice(0, -5))
    .filter(family => primary === family || primary.startsWith(family + '-')).sort((a, b) => b.length - a.length)[0] || primary
}

function archiveTitle(base, body, eol) {
  const short = Array.from(base).slice(0, 52).join('').replace(/[. ]+$/, '')
  const name = short + '-续卷-' + fileHash(base + '\n' + body)
  return { file: name + '.md', text: '# ' + name + eol + eol + '> 主题续卷，正文逐段保留。' + eol + eol + body }
}

async function stageArchives(edit, base, family, blocks, eol, active) {
  if (!blocks.length) return
  const result = []
  let pending = []
  const make = list => archiveTitle(base, list.join(''), eol)
  for (const content of blocks) {
    if (bytes(make([content]).text) > edit.limits.topic) block('entry-too-large')
    if (pending.length && (pending.length >= edit.limits.entries || bytes(make([...pending, content]).text) > edit.limits.topic)) {
      result.push(make(pending)); pending = []
    }
    pending.push(content)
  }
  if (pending.length) result.push(make(pending))
  if (result.length + edit.changes.size + 3 > MAX_BATCH_FILES) block('too-many-volumes')
  const masterName = family + '-主.md'
  const masterPath = edit.prefix + masterName
  const oldMaster = await edit.text(masterPath)
  const nl = lineEnding(oldMaster || eol)
  const indexHeader = '<!-- amem:auto-volumes -->'
  const indexFooter = '<!-- /amem:auto-volumes -->'
  const start = oldMaster.indexOf(indexHeader), end = oldMaster.indexOf(indexFooter)
  if (!markdownHeadings(oldMaster).balanced || (start >= 0) !== (end >= 0) ||
      (start >= 0 && (end < start || oldMaster.indexOf(indexHeader, start + indexHeader.length) >= 0 || oldMaster.indexOf(indexFooter, end + indexFooter.length) >= 0))) block('ambiguous-topic-directory')
  const links = [...(active && active !== masterName ? [active] : []), ...result.map(row => row.file)]
  const existing = start >= 0 ? oldMaster.slice(start + indexHeader.length, end) : ''
  const link = file => '- [' + safeLabel(stem(file)) + '](<' + file.replaceAll('%', '%25').replaceAll('>', '%3E') + '>)'
  const newLinks = links.map(link).filter(line => !existing.split(/\r?\n/).includes(line))
  const master = start >= 0 ? oldMaster.slice(0, end) + newLinks.map(line => line + nl).join('') + oldMaster.slice(end)
    : addBlock(oldMaster || '# ' + family + '：主索引' + nl + nl + '> 子主题指引与覆盖范围；正文见各卷。' + nl,
      ['## 自动归档索引', '', indexHeader, ...newLinks, indexFooter].join(nl), nl)
  if (!budgetedTopic(master, edit.limits)) block('topic-directory-over-budget')
  const oldTerms = active ? indexedTopics(await edit.text(INDEX), edit.prefix).find(row => row.file === active)?.items || [] : []
  for (const row of result) {
    await edit.stage(edit.prefix + row.file, row.text, true)
    await indexTopic(edit, row.file, stem(row.file), row.text, [...oldTerms, safeLabel(base)])
  }
  await edit.stage(masterPath, master)
  await indexTopic(edit, masterName, stem(masterName), master, ['主索引', '子主题', '覆盖', '指引', '拆成'])
}

async function optimizeTopic(edit, file, source) {
  const { blocks, prefix, balanced } = topicBlocks(source)
  if (!balanced || !blocks.length) block('ambiguous-topic')
  const unique = uniqueBlocks(blocks)
  const deduped = prefix + unique.map(b => b.text).join('')
  if (budgetedTopic(deduped, edit.limits)) return deduped
  if (file.endsWith('-主.md')) block('topic-directory-over-budget')
  const eol = lineEnding(source)
  const family = familyOf(file, indexedTopics(await edit.text(INDEX), edit.prefix))
  const masterName = family + '-主.md'
  const link = '> 续卷见[主索引](<' + masterName.replaceAll('%', '%25') + '>)。'
  const head = prefix.includes(link) ? prefix : addBlock(prefix, link, eol)
  if (bytes(head) > edit.limits.topic) block('entry-too-large')
  const keep = []
  for (const b of unique) {
    if (keep.length >= edit.limits.entries || bytes(head + keep.join('') + b.text) > edit.limits.topic) break
    keep.push(b.text)
  }
  const older = unique.slice(keep.length).map(b => b.text)
  const base = stem(file).replace(/-续卷-[a-f0-9]{12}$/, '')
  await stageArchives(edit, base, family, older, eol, file)
  return head + keep.join('')
}

/** Only explicitly variable-memory sections are eligible; policy, budget and index remain in the root. */
function movableRootBlocks(text) {
  const { headings, balanced } = markdownHeadings(text)
  const matches = headings.filter(h => h.level === 2 && h.title === '已沉淀的记忆')
  if (!balanced || matches.length !== 1) return []
  const section = matches[0]
  const end = headings.find(h => h.offset > section.offset && h.level <= 2)?.offset ?? text.length
  const items = headings.filter(h => h.offset > section.offset && h.offset < end && h.level === 3)
  return items.map((item, i) => ({ ...item, end: items[i + 1]?.offset ?? end }))
    .map(item => ({ ...item, text: text.slice(item.offset, item.end) }))
    .filter(item => !/<!--|mem-budget|\]\s*\(|^\s*\[[^\]]+\]:|^>\s*(?:条目正文|本文件)/m.test(item.text))
}

async function optimizeRoot(edit) {
  const root = await edit.text(INDEX)
  if (bytes(root) <= edit.limits.root) return false
  const removable = movableRootBlocks(root)
  if (!removable.length) block('no-safe-root-blocks')
  const eol = lineEnding(root)
  const seen = new Set(), duplicates = new Set()
  for (const b of removable) {
    if (seen.has(b.text)) duplicates.add(b)
    seen.add(b.text)
  }
  const remove = new Set(duplicates)
  const cut = () => [...remove].sort((a, b) => b.offset - a.offset)
    .reduce((text, item) => text.slice(0, item.offset) + text.slice(item.end), root)
  if (bytes(cut()) <= edit.limits.root) { await edit.stage(INDEX, cut()); return true }
  // Try the fewest whole blocks that reclaim enough room, including the new index rows.
  const saved = new Map(edit.changes)
  const wrapped = b => '## 下沉条目' + eol + eol + b.text
  const eligible = removable.filter(b => !duplicates.has(b) && bytes(archiveTitle('记忆下沉', wrapped(b), eol).text) <= edit.limits.topic)
    .sort((a, b) => bytes(b.text) - bytes(a.text))
  const moved = []
  for (const b of eligible) {
    moved.push(b); remove.add(b)
    const next = cut()
    if (bytes(next) > edit.limits.root) continue
    await edit.stage(INDEX, next)
    await stageArchives(edit, '记忆下沉', '记忆下沉', moved.slice().sort((a, b) => a.offset - b.offset).map(wrapped), eol)
    if (bytes(await edit.text(INDEX)) <= edit.limits.root) return true
    edit.changes.clear()
    for (const [p, change] of saved) edit.changes.set(p, change)
  }
  block('root-index-over-budget')
}

async function sharedLimits(sharedRoot) {
  try { return await withSharedMemoryStore(sharedRoot, async store => limitsFrom((await store.read(INDEX)).content)) }
  catch (error) { if (error?.code === 'ENOENT') return limitsFrom(''); throw error }
}

async function withScope(options, run) {
  const { scope, root, sharedRoot, protectedRoot } = options
  assertScope(root, protectedRoot, sharedRoot, scope)
  const budget = scope === 'project' ? await sharedLimits(sharedRoot) : undefined
  return storeFor(scope)(root, async store => {
    const rootText = (await store.read(INDEX)).content || ''
    return run(store, budget || limitsFrom(rootText), rootText)
  })
}

export function isArchiveTopic(filename) { return /-续卷-[a-f0-9]{12}\.md$/.test(filename) }

/** The background writer appends through this plan; an overflow and its index updates commit together. */
export async function writeBudgetedEntry(options) {
  const { plan, when, dryRun, autoMaintain } = options
  return withScope(options, async (store, limits) => {
    if (isArchiveTopic(plan.topic)) block('archive-is-read-only')
    const edit = editPlan(store, plan.scope, limits)
    const target = edit.prefix + plan.topic
    const observed = await edit.snapshot(target)
    const composed = composeTopic({ existingText: observed.content, entries: [plan], scope: plan.scope,
      topicLabel: stem(plan.topic), when })
    if (!composed.changed) return [{ topic: plan.topic, skipped: composed.skipped, changed: false }]
    let next = composed.text
    if (!budgetedTopic(next, limits)) {
      if (!autoMaintain) block('topic-over-budget')
      next = await optimizeTopic(edit, plan.topic, next)
    }
    await indexTopic(edit, plan.topic, stem(plan.topic), next, splitKeywords(plan.tags), next !== composed.text)
    await edit.stage(target, next)
    if (edit.changes.has(INDEX) && bytes(await edit.text(INDEX)) > limits.root) {
      if (!autoMaintain) block('root-index-over-budget')
      await optimizeRoot(edit)
    }
    const requests = [...edit.changes.values()]
    // Keep the index last: a reader must never discover a volume before its file is present.
    requests.sort((a, b) => Number(a.path === INDEX) - Number(b.path === INDEX))
    if (dryRun) return requests.map(row => ({ path: row.path, dryRun: true, bytes: bytes(row.content) }))
    return (await store.write(requests)).map(result => result.path === target ? { ...result, topic: plan.topic } : result)
  })
}

/** Bounded round-robin of indexed topics, independent of whether the model finds new entries. */
export async function maintainMemoryScope(options) {
  return withScope(options, async (store, limits, rootText) => {
    const { scope, offset = 0 } = options
    const results = []
    async function attempt(file, work) {
      const edit = editPlan(store, scope, limits)
      const coordinate = file === INDEX ? file : edit.prefix + file
      try {
        const before = (await edit.snapshot(coordinate)).content
        if (before === undefined || !await work(edit, before)) return
        const requests = [...edit.changes.values()].sort((a, b) => Number(a.path === INDEX) - Number(b.path === INDEX))
        const actions = await store.write(requests)
        results.push({ target: coordinate, outcome: 'optimized', beforeBytes: bytes(before),
          afterBytes: bytes(await edit.text(coordinate)), actions })
      } catch (error) {
        results.push({ target: coordinate, outcome: 'maintenance-blocked', reasonCode: error instanceof BudgetBlocked ? error.code : 'maintenance-io', actions: [] })
      }
    }
    if (bytes(rootText) > limits.root) await attempt(INDEX, optimizeRoot)
    const indexed = [...new Set(indexedTopics(rootText, prefixFor(scope)).map(row => row.file))]
    const prefix = prefixFor(scope)
    const touched = (options.targets || []).map(path => canonicalTopic(path, prefix)).filter(Boolean).map(path => path.slice(prefix.length))
    const count = options.scan === false ? 0 : Math.min(indexed.length, TOPICS_PER_PASS)
    const scan = Array.from({ length: count }, (_, i) => indexed[(offset + i) % indexed.length])
    for (const file of new Set([...touched, ...scan])) {
      await attempt(file, async (edit, before) => {
        if (budgetedTopic(before, limits)) return false
        const next = await optimizeTopic(edit, file, before)
        await edit.stage(edit.prefix + file, next)
        await indexTopic(edit, file, stem(file), next)
        if (edit.changes.has(INDEX) && bytes(await edit.text(INDEX)) > limits.root) await optimizeRoot(edit)
        return true
      })
    }
    return { results, nextOffset: indexed.length ? (offset + count) % indexed.length : 0 }
  })
}
