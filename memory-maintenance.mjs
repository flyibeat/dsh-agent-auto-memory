/** Local-only, lossless memory budget maintenance. No model reads the files being reorganized. */
import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve } from 'node:path'
import { withSharedMemoryStore } from './memory-store.mjs'
import { withProjectMemoryStore } from './project-memory-store.mjs'
import { MAX_BATCH_FILES } from './memory-transaction.mjs'
import { openCatalog, stageCatalog, catalogEntry, internalPath, upsertTopic, recordUse, lookup, brief, legacyView } from './topic-catalog.mjs'
import { composeTopic, keywordsFromTopic, lineEnding, markdownHeadings,
  missingKeywords, parseBudget, splitKeywords, topicBlocks,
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
async function editPlan(store, scope, limits, options) {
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
  const cat = await openCatalog(snapshot, scope, await text(INDEX))
  const hotLimit = Number.isSafeInteger(options.hotLimit) && options.hotLimit > 0 ? options.hotLimit : (cat.hotLimit ?? 48)
  const isolateDays = Number.isSafeInteger(options.isolateDays) && options.isolateDays >= 0 ? options.isolateDays : 180
  return { store, scope, prefix, limits, snapshot, text, stage, changes, cat, hotLimit, isolateDays, now: options.now ?? Date.now() }
}

function indexedTopics(cat, prefix) {
  return [...cat.rows.values()].filter(row => !row.hiddenAt).flatMap(row => {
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

async function indexTopic(edit, file, label, content, preferred = [], refresh = true) {
  const path = edit.prefix + file
  const prior = catalogEntry(edit.cat, path)
  if (prior?.hiddenAt) block('topic-isolated')
  if (prior && !refresh) {
    prior.updated = edit.now
    prior.items = [...new Set([...prior.items,...preferred.filter(w=>!/[`|\r\n]/.test(w) && w.length<=64 && !missingKeywords(w,content).length)])].slice(0,Math.max(40,prior.items.length))
    prior.verified = prior.items.filter(term=>!missingKeywords(term,content).length)
    return
  }
  const terms = keywordCell(content, [...(prior?.items || []), ...preferred], label)
  upsertTopic(edit.cat, path, label, splitKeywords(terms), refresh, edit.now)
}

function requestsFor(edit) {
  return [...edit.changes.values()].sort((a,b) => Number(a.path === INDEX) - Number(b.path === INDEX))
}

async function finishIndex(edit, auto = true) {
  await stageCatalog(edit)
  if (bytes(await edit.text(INDEX)) > edit.limits.root) {
    if (!auto) block('root-index-over-budget')
    await optimizeRoot(edit)
    await stageCatalog(edit)
    if (bytes(await edit.text(INDEX)) > edit.limits.root) block('root-index-over-budget')
  }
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
  const oldTerms = active ? indexedTopics(edit.cat, edit.prefix).find(row => row.file === active)?.items || [] : []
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
  const family = familyOf(file, indexedTopics(edit.cat, edit.prefix))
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
  if (!balanced || matches.length > 1) return []
  const out = []
  // A free-standing heading is not a grant: require a literal, user-controlled suffix.
  for (const h of headings) {
    if (h.level !== 2 || !h.title.endsWith('[可下沉]')) continue
    const end = headings.find(x => x.offset > h.offset && x.level <= 2)?.offset ?? text.length
    out.push({ ...h, end })
  }
  if (matches.length) {
    const section = matches[0]
    const end = headings.find(h => h.offset > section.offset && h.level <= 2)?.offset ?? text.length
    const items = headings.filter(h => h.offset > section.offset && h.offset < end && h.level === 3)
    for (const [i,h] of items.entries()) out.push({ ...h, end: items[i + 1]?.offset ?? end })
  }
  return out.map(item => ({ ...item, text: text.slice(item.offset, item.end) }))
    .filter(item => !/<!--|mem-budget|\]\s*\(|^\s*\[[^\]]+\]:|^>\s*(?:条目正文|本文件)|固定|勿删|用户偏好|用户明确要求|保护层|主题索引|不得下沉|常驻|全局规则/m.test(item.text))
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
  const originalCatalog = structuredClone(edit.cat.rows)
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
    await stageCatalog(edit)
    if (bytes(await edit.text(INDEX)) <= edit.limits.root) return true
    edit.cat.rows = structuredClone(originalCatalog)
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
    const edit = await editPlan(store, plan.scope, limits, options)
    const target = edit.prefix + plan.topic
    if (catalogEntry(edit.cat, target)?.hiddenAt) block('topic-isolated')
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
    edit.isolateDays = 0
    await finishIndex(edit, autoMaintain)
    const requests = requestsFor(edit)
    if (dryRun) return requests.filter(r => !internalPath(r.path)).map(row => ({ path: row.path, dryRun: true, bytes: bytes(row.content) }))
    const committed = await store.write(requests)
    return committed.filter(r => !internalPath(r.path)).map(result => result.path === target ? { ...result, topic: plan.topic } : result)
  })
}

/** Bounded round-robin of indexed topics, independent of whether the model finds new entries. */
export async function maintainMemoryScope(options) {
  return withScope(options, async (store, limits, rootText) => {
    const { scope, offset = 0 } = options
    const results = []
    async function attempt(file, work) {
      const coordinate = file === INDEX ? file : prefixFor(scope) + file
      try {
        const before = (await store.read(coordinate)).content
        if (before === undefined) return
        if (file !== INDEX && budgetedTopic(before, limits)) {
          const known = catalogEntry(cat,coordinate)
          if (known) verified.set(coordinate,known.items.filter(term=>!missingKeywords(term,before).length))
          return
        }
        const edit = await editPlan(store, scope, limits, options)
        if ((await edit.text(coordinate)) !== before) block('revision-conflict')
        await work(edit, before)
        await finishIndex(edit)
        const requests = requestsFor(edit)
        if (!requests.length) return
        const actions = (await store.write(requests)).filter(r => !internalPath(r.path))
        if (actions.length) results.push({ target: coordinate, outcome: 'optimized', beforeBytes: bytes(before),
          ...(file === INDEX && actions.length === 1 ? { indexOnly:true } : {}),
          afterBytes: bytes(await edit.text(coordinate)), actions })
      } catch (error) {
        results.push({ target: coordinate, outcome: 'maintenance-blocked', reasonCode: error instanceof BudgetBlocked || ['ambiguous-index','catalog-unavailable'].includes(error?.code) ? error.code : 'maintenance-io', actions: [] })
      }
    }
    let cat
    try { cat = await openCatalog(store.read, scope, rootText) } catch (error) {
      return { results: [{target: INDEX, outcome: 'maintenance-blocked', reasonCode: error.code === 'ambiguous-index' ? error.code : 'catalog-unavailable', actions: []}], nextOffset: offset }
    }
    const indexed = [...new Set(indexedTopics(cat, prefixFor(scope)).map(row => row.file))]
    const prefix = prefixFor(scope)
    const verified = new Map()
    const touched = (options.targets || []).map(path => canonicalTopic(path, prefix)).filter(Boolean).map(path => path.slice(prefix.length))
    const count = options.scan === false ? 0 : Math.min(indexed.length, TOPICS_PER_PASS)
    const scan = Array.from({ length: count }, (_, i) => indexed[(offset + i) % indexed.length])
    for (const file of new Set([...touched, ...scan])) {
      await attempt(file, async (edit, before) => {
        const next = await optimizeTopic(edit, file, before)
        await edit.stage(edit.prefix + file, next)
        await indexTopic(edit, file, stem(file), next)
        return true
      })
    }
    await attempt(INDEX, async edit => {
      for (const [path,words] of verified) {
        const topic = catalogEntry(edit.cat,path)
        if (topic) topic.verified = words.filter(word=>topic.items.includes(word))
      }
      for (const file of touched) {
        const topic = catalogEntry(edit.cat,prefix+file)
        if (topic) topic.updated = edit.now
      }
      for (const path of options.used || []) recordUse(catalogEntry(edit.cat, path), edit.now)
    })
    // Hit tracking is local and never schedules model work.
    return { results, nextOffset: indexed.length ? (offset + count) % indexed.length : 0 }
  })
}

/** Metadata-only discovery. Only an actual lookup of one topic or an explicit use raises heat. */
export async function queryTopics(options, { query = '', isolated = false, background = false, limit = 12, offset = 0 } = {}) {
  return withScope(options, async (store, limits, rootText) => {
    const cat = await openCatalog(store.read, options.scope, rootText)
    const hits = lookup(cat,query,{ isolated, includeHot: background, now: options.now, limit: Infinity })
    const result = []
    for (const {row,tier} of hits) {
      const path = canonicalTopic(row.path, prefixFor(options.scope))
      if (!path || (background && isArchiveTopic(path))) continue
      if (offset > 0) { offset--; continue }
      result.push({ scope: options.scope, path, topic: path.split('/').at(-1), label: row.label, keywords: brief(row), tier, pinned: !!row.pin })
      if (result.length >= limit) break
    }
    return result
  })
}

export async function manageTopic(options, path, action) {
  return withScope(options, async (store, limits) => {
    const edit = await editPlan(store, options.scope, limits, options)
    const target = canonicalTopic(path, edit.prefix)
    const row = target && catalogEntry(edit.cat, target)
    if (!row || canonicalTopic(row.path,edit.prefix) !== target) block('unknown-topic')
    if (row.hiddenAt && action !== 'restore') block('topic-isolated')
    if (action === 'restore') { delete row.hiddenAt; recordUse(row, edit.now) }
    else if (action === 'use') recordUse(row, edit.now)
    else if (action === 'pin') row.pin = true
    else if (action === 'unpin') delete row.pin
    else block('invalid-topic-action')
    edit.isolateDays = 0
    await finishIndex(edit,false)
    if (edit.changes.size) await store.write(requestsFor(edit))
    return { path, action, pinned: !!row.pin }
  })
}

/** Explicit upgrade of a root index only. Do not scan, change or auto-archive any topic body. */
export async function migrateIndex(options, expectedRevision, apply = false) {
  return withScope(options, async (store, limits) => {
    const edit = await editPlan(store, options.scope, limits, options)
    const root = await edit.snapshot(INDEX)
    if (!root.content || root.expectedRevision !== expectedRevision) block('revision-conflict')
    edit.isolateDays = 0
    await stageCatalog(edit)
    const requests = requestsFor(edit)
    if (requests.some(r => r.path !== INDEX && !internalPath(r.path))) block('unexpected-migration-target')
    const size = bytes(await edit.text(INDEX))
    if (size > limits.root) block('root-index-over-budget')
    const result = {entries:edit.cat.rows.size, bytes:size, changed:requests.length, applied:false}
    if (apply && requests.length) {
      if ((await store.read(INDEX)).expectedRevision !== expectedRevision) block('revision-conflict')
      await store.write(requests)
      result.applied = true
    }
    return result
  })
}

/** Offline rollback only. Keep the v2 archive and all additions; refuse to truncate a large root. */
export async function rollbackIndex(options, apply = false) {
  return withScope(options, async (store, limits, text) => {
    const cat = await openCatalog(store.read,options.scope,text)
    const content = legacyView(cat,text)
    const result = { entries: cat.rows.size, bytes: bytes(content), limit: limits.root, applied: false }
    if (apply) {
      if (result.bytes > limits.root) block('root-index-over-budget')
      const snapshot = await store.read(INDEX)
      if (snapshot.content !== text) block('revision-conflict')
      await store.write([{path: INDEX, content, expectedRevision: snapshot.expectedRevision}])
      result.applied = true
    }
    return result
  })
}
