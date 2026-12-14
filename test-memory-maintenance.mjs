import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { atomicWriteAuxiliary, contentRevision, supportDirectory } from './atomic-memory-store.mjs'
import { parseIndexRows, topicBlocks, missingKeywords } from './compose.mjs'
import { maintainMemoryScope, writeBudgetedEntry } from './memory-maintenance.mjs'
import { batchJournal } from './memory-transaction.mjs'
import { writeSharedMemory } from './memory-store.mjs'

function index(rows, eol = '\n') {
  return ['## 主题索引', '', '| 主题 | 文件 | 关键词 |', '|---|---|---|',
    ...rows.map(([p, kw]) => '| ' + kw + ' | \x60' + p + '\x60 | ' + kw + ' |'), '', ''].join(eol)
}
const budget = (root = 1, topic = 1, entries = 2) => '> mem-budget root-kb=' + root + ' longdoc-kb=' + topic + ' longdoc-entries=' + entries + '\n'
async function fixture(t) {
  const temp = await fs.mkdtemp(join(tmpdir(), 'amem-maint-'))
  const sharedRoot = join(temp, 'shared')
  const protectedRoot = join(temp, 'dsh')
  const projectRoot = join(temp, 'project')
  await fs.mkdir(join(sharedRoot, 'topics'), { recursive: true })
  await fs.mkdir(protectedRoot)
  await fs.mkdir(join(projectRoot, '.agents', 'topics'), { recursive: true })
  await fs.writeFile(join(protectedRoot, 'AGENTS.md'), '# 受保护\n' + '保'.repeat(1000))
  const protectedBefore = await fs.readFile(join(protectedRoot, 'AGENTS.md'))
  t.after(async () => {
    await fs.rm(temp, { recursive: true, force: true })
    for (const r of [sharedRoot, projectRoot]) await fs.rm(supportDirectory(r), { recursive: true, force: true })
  })
  return { sharedRoot, projectRoot, protectedRoot, protectedBefore,
    opts: { root: sharedRoot, sharedRoot, protectedRoot, scope: 'personal' } }
}
const section = (title, text, nl = '\n') => ['## ' + title, '', text, '', ''].join(nl)
const bodyOf = async (root, p) => fs.readFile(join(root, p), 'utf8')
const topicDocs = async (root, sub = 'topics') => Promise.all((await fs.readdir(join(root, sub))).sort().map(p => bodyOf(root, join(sub, p))))
async function assertIndexed(root, pathPrefix) {
  const rows = parseIndexRows(await bodyOf(root, 'AGENTS.md'))
  assert.equal(new Set(rows.map(r => r.path)).size, rows.length)
  const files = await fs.readdir(join(root, pathPrefix))
  assert.deepEqual(rows.map(r => r.path).sort(), files.map(f => pathPrefix + '/' + f).sort())
  for (const r of rows) assert.deepEqual(missingKeywords(r.keywords, await bodyOf(root, r.path)), [], r.path)
}

test('variable root overflow moves only required complete sections; rules and budget stay byte-identical', async (t) => {
  const f = await fixture(t)
  const rules = '# 共享根\n' + budget() + '\n## 规则\n不要改这一段。\n\n'
  const little = '### 当前判断\n\n保留这个短块。\n\n'
  const large = '### 可下沉判断\n\n' + '留档'.repeat(145) + '\n\n'
  const original = rules + '## 已沉淀的记忆\n\n' + little + large + index([])
  assert.ok(Buffer.byteLength(original) > 1024)
  await fs.writeFile(join(f.sharedRoot, 'AGENTS.md'), original)
  const result = await maintainMemoryScope(f.opts)
  assert.equal(result.results.length, 1)
  const report = result.results[0]
  assert.equal(report.outcome, 'optimized')
  assert.ok(report.beforeBytes > 1024 && report.afterBytes <= 1024)
  const root = await bodyOf(f.sharedRoot, 'AGENTS.md')
  assert.ok(root.startsWith(rules) && root.includes(little))
  assert.ok(!root.includes(large))
  assert.ok((await topicDocs(f.sharedRoot)).some(doc => doc.includes(large)), 'exact moved block')
  assert.equal(await fs.readFile(report.actions.find(x => x.path === 'AGENTS.md').backup, 'utf8'), original)
  await assertIndexed(f.sharedRoot, 'topics')
  assert.deepEqual((await maintainMemoryScope(f.opts)).results, [])
  assert.deepEqual(await fs.readFile(join(f.protectedRoot, 'AGENTS.md')), f.protectedBefore)
})

test('over-entry topic is split exactly (including CRLF and fenced headings), indexed, and backed up once', async (t) => {
  const f = await fixture(t)
  const nl = '\r\n'
  const name = '检测-方案.md'
  const first = section('检测新结论', '第一段内容', nl)
  const second = section('检测旧依据', ['\x60\x60\x60md', '## 示例，不是条目', '\x60\x60\x60', '依据原文'].join(nl), nl)
  const third = section('检测历史判据', '旧判断是需要保留的信息。', nl)
  const original = '# 检测方案' + nl + nl + first + second + third
  const shared = f.sharedRoot
  await fs.writeFile(join(shared, 'topics', name), original)
  await fs.writeFile(join(shared, 'AGENTS.md'), '# 索引\n' + budget(4) + '\n' + index([['topics/' + name, '检测历史判据']]))
  const r = await maintainMemoryScope(f.opts)
  const report = r.results[0]
  assert.equal(report.outcome, 'optimized')
  const docs = await topicDocs(shared)
  assert.equal(docs.length, 3)
  assert.ok(docs.every(d => topicBlocks(d).blocks.length <= 2 && Buffer.byteLength(d) <= 1024))
  for (const raw of [first, second, third]) assert.equal(docs.filter(doc => doc.includes(raw)).length, 1, 'one exact live copy of each entry')
  assert.equal(await fs.readFile(report.actions.find(x => x.path === 'topics/' + name).backup, 'utf8'), original)
  await assertIndexed(shared, 'topics')
  assert.deepEqual((await maintainMemoryScope(f.opts)).results, [])
})

test('new project entry that crosses the shared budget automatically spills within that project, not the shared root', async (t) => {
  const f = await fixture(t)
  const rel = '.agents/topics/项目-规则.md'
  const prior = '# 项目规则\n\n' + section('旧守恒', '保留这一条旧记录。') + section('旧对照', '保留另一条旧记录。')
  const sourceBudget = '# 共享\n' + budget(4, 1, 2)
  await fs.writeFile(join(f.sharedRoot, 'AGENTS.md'), sourceBudget)
  await fs.writeFile(join(f.projectRoot, 'AGENTS.md'), '# 项目\n' + budget(40, 120, 120) + '\n' + index([[rel, '旧守恒']]))
  await fs.writeFile(join(f.projectRoot, rel), prior)
  const opts = { ...f.opts, root: f.projectRoot, scope: 'project', autoMaintain: true, when: '2026-01-01',
    plan: { scope: 'project', topic: '项目-规则.md', title: '量纲检查', body: '新增结论：用最小量纲直接复算。', tags: '量纲、复算' } }
  const dry = await writeBudgetedEntry({ ...opts, dryRun: true })
  assert.ok(dry.length > 1 && dry.every(row => row.dryRun))
  assert.equal(await bodyOf(f.projectRoot, rel), prior)
  assert.equal((await fs.readdir(join(f.projectRoot, '.agents/topics'))).length, 1)
  const writes = await writeBudgetedEntry(opts)
  assert.ok(writes.some(row => row.path === rel && row.revision))
  assert.ok((await bodyOf(f.projectRoot, rel)).includes('新增结论'))
  const docs = await topicDocs(f.projectRoot, '.agents/topics')
  assert.ok(docs.every(d => topicBlocks(d).blocks.length <= 2))
  assert.ok(docs.some(d => d.includes('保留另一条旧记录。')))
  assert.equal(await bodyOf(f.sharedRoot, 'AGENTS.md'), sourceBudget)
  assert.deepEqual(await fs.readdir(join(f.sharedRoot, 'topics')), [])
  await assertIndexed(f.projectRoot, '.agents/topics')
})

test('exact duplicates are compacted locally; neither ambiguous, indivisible, nor protected material is rewritten', async (t) => {
  const f = await fixture(t)
  const dup = section('同一条目', '内容逐字相同。')
  const cases = { '重复.md': '# 重复\n\n' + dup.repeat(3),
    '超长.md': '# 超长\n\n' + section('不可拆整段', '长'.repeat(500)),
    '围栏.md': '# 未闭合\n\n## 围栏\n\n~~~md\n' + '围'.repeat(500) }
  await fs.writeFile(join(f.sharedRoot, 'AGENTS.md'), '# 共享\n' + budget(4) + '\n' + index([[ 'topics/重复.md', '同一条目' ], [ 'topics/超长.md', '不可拆整段' ], [ 'topics/围栏.md', '围栏' ]]))
  for (const [name, text] of Object.entries(cases)) await fs.writeFile(join(f.sharedRoot, 'topics', name), text)
  const pass = await maintainMemoryScope(f.opts)
  assert.equal(pass.results[0].outcome, 'optimized')
  assert.equal(await bodyOf(f.sharedRoot, 'topics/重复.md'), '# 重复\n\n' + dup)
  assert.equal(pass.results[1].reasonCode, 'entry-too-large')
  assert.equal(pass.results[2].reasonCode, 'ambiguous-topic')
  for (const name of ['超长.md','围栏.md']) assert.equal(await bodyOf(f.sharedRoot, 'topics/' + name), cases[name])
  assert.equal((await fs.readdir(join(f.sharedRoot, 'topics'))).length, 3)
  await assert.rejects(maintainMemoryScope({ ...f.opts, root: f.protectedRoot }), /protected-root/)
  assert.deepEqual(await fs.readFile(join(f.protectedRoot, 'AGENTS.md')), f.protectedBefore)
})

test('root made only of protected prose fails closed, retaining its byte-exact contents', async (t) => {
  const f = await fixture(t)
  const original = '# 共享\n' + budget() + '\n## 受保护规则\n' + '规则'.repeat(220) + '\n' + index([])
  await fs.writeFile(join(f.sharedRoot, 'AGENTS.md'), original)
  const pass = await maintainMemoryScope(f.opts)
  assert.equal(pass.results[0].reasonCode, 'no-safe-root-blocks')
  assert.equal(await bodyOf(f.sharedRoot, 'AGENTS.md'), original)
  assert.deepEqual(await fs.readdir(join(f.sharedRoot, 'topics')), [])
})

test('interrupted batch is rolled back before the next legacy single-file write', async (t) => {
  const f = await fixture(t)
  const rootText = '# 未更新的索引\n'
  await fs.writeFile(join(f.sharedRoot, 'AGENTS.md'), rootText)
  const archive = 'topics/未完成卷.md'
  const body = '# 已创建但未登记\n'
  await fs.writeFile(join(f.sharedRoot, archive), body)
  await atomicWriteAuxiliary(batchJournal(f.sharedRoot), Buffer.from(JSON.stringify({ version: 1, root: f.sharedRoot, files: [
    { relativePath: archive, target: join(f.sharedRoot, archive), previousRevision: 'absent', newRevision: contentRevision(body) },
    { relativePath: 'AGENTS.md', target: join(f.sharedRoot, 'AGENTS.md'), previousRevision: contentRevision(rootText), newRevision: contentRevision('# 完成态\n') },
  ] })))
  await writeSharedMemory(f.sharedRoot, { path: 'topics/合法新写入.md', content: '# 新写入\n', expectedRevision: 'absent' })
  await assert.rejects(fs.stat(join(f.sharedRoot, archive)), { code: 'ENOENT' })
  assert.equal(await bodyOf(f.sharedRoot, 'AGENTS.md'), rootText)
  await assert.rejects(fs.stat(batchJournal(f.sharedRoot)), { code: 'ENOENT' })
})

test('successful exact writer triggers local-only maintenance at the same turn boundary, without scheduling a model', async (t) => {
  const f = await fixture(t)
  const prevHome = process.env.DSH_HOME, prevAgents = process.env.DSH_AGENTS_HOME
  process.env.DSH_HOME = f.protectedRoot
  process.env.DSH_AGENTS_HOME = f.sharedRoot
  t.after(() => {
    if (prevHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevHome
    if (prevAgents === undefined) delete process.env.DSH_AGENTS_HOME; else process.env.DSH_AGENTS_HOME = prevAgents
  })
  const { createBackgroundRunner } = await import('./background.mjs')
  const { applyMemoryTool } = await import('./memory-tool.mjs')
  const { readSessionWrites } = await import('./writes-route.mjs')
  const { setTimeout: delay } = await import('node:timers/promises')
  let fire, requests = 0
  createBackgroundRunner({ on(event, fn) { if (event === 'session/event') fire = fn },
    logger: { warn() {} }, llm: { async *stream() { requests++; throw new Error('should not call the model') } } }, { delivery: 'inline' })
  const defs = new Map()
  applyMemoryTool({ tools: { register(tool) { defs.set(tool.name, tool) } } })
  const session = { id: 'local-maintenance', turn: 3, header: { cwd: f.projectRoot } }
  await fs.writeFile(join(f.sharedRoot, 'AGENTS.md'), '# 共享\n' + budget(4))
  const original = '# 参考\n\n' + section('日常约定', '定向读取。') + section('验收口径', '逐项对照。') + section('排查规则', '用真实日志。')
  const result = await defs.get('write_shared_memory').execute({ path: 'topics/参考.md', content: original, expectedRevision: 'absent' }, { agent: { session } })
  assert.equal(result.revision, contentRevision(original))
  assert.equal(await bodyOf(f.sharedRoot, result.path), original, 'exact-write return value is not rewritten before the turn ends')
  fire(session, { type: 'turn/end', seq: 21, data: { turn: 3, reason: { kind: 'completed' } } })
  const deadline = Date.now() + 5000
  let record
  do {
    record = readSessionWrites(session.id).find(row => row.kind === 'maintenance')
    if (!record) await delay(10)
  } while (!record && Date.now() < deadline)
  assert.equal(record?.outcome, 'optimized')
  assert.equal(requests, 0)
  assert.ok(topicBlocks(await bodyOf(f.sharedRoot, result.path)).blocks.length <= 2)
  await assertIndexed(f.sharedRoot, 'topics')
})
