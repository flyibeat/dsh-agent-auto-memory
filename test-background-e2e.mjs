import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-e2e-'))
const agentsRoot = path.join(temp, 'agents')
const dshRoot = path.join(temp, 'dsh')
fs.mkdirSync(agentsRoot, { recursive: true })
fs.mkdirSync(dshRoot, { recursive: true })
process.env.DSH_AGENTS_HOME = agentsRoot
process.env.DSH_HOME = dshRoot

const rootFile = path.join(agentsRoot, 'AGENTS.md')
const rootText = '# 共享记忆与主题索引\n\n## 主题索引\n\n| 主题 | 文件 | 关键词 |\n|---|---|---|\n| 通用经验-主 | \x60topics/通用经验-主.md\x60 | 通用、经验 |\n'
fs.writeFileSync(rootFile, rootText, 'utf8')

const promptFile = path.join(temp, 'prompt.md')
fs.writeFileSync(promptFile, '后台抽取提示（测试用）\n', 'utf8')

const { createBackgroundRunner, takeReceipts } = await import('./background.mjs')

const handlers = new Map()
const ctx = {
  on(event, fn) { const list = handlers.get(event) || []; list.push(fn); handlers.set(event, list) },
  logger: { info() {}, warn() {} },
  llm: {
    async *stream() {
      yield { type: 'text-delta', index: 0, text: '{"entries":[{"scope":"personal","topic":"通用经验-主.md","title":"后台写入器测试条目","body":"结论：后台写入可用。\\n为什么：端到端跑通。\\n怎么做：保持审计。","tags":"后台写入、审计、测试条目"}]}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  },
}
const runner = createBackgroundRunner(ctx, { delivery: 'background', promptPath: promptFile })
const session = { id: 's1', header: { origin: undefined, cwd: path.join(temp, 'project') } }
const emit = (event, ...args) => { for (const fn of handlers.get(event) || []) fn(...args) }

emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
emit('session/event', session, { type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '以后日志都要带时间戳' }] } } })
emit('session/event', session, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '记住了。' }] } } })
assert.equal(runner.schedule({ session, turn: 1, kind: 'explicit', cwd: session.header.cwd, model: { provider: 'fake', model: 'fake' } }), true)
emit('session/event', session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

const target = path.join(agentsRoot, 'topics', '通用经验-主.md')
const audit = path.join(dshRoot, 'logs', 'agent-auto-memory-background.jsonl')
const deadline = Date.now() + 3000
while (Date.now() < deadline) {
  if (fs.existsSync(target) && fs.readFileSync(target, 'utf8').includes('后台写入器测试条目') && fs.existsSync(audit)) break
  await new Promise((r) => setTimeout(r, 50))
}

assert.ok(fs.existsSync(target), 'topic written')
const topic = fs.readFileSync(target, 'utf8')
assert.ok(topic.includes('## 后台写入器测试条目（'), 'entry heading with date')
assert.ok(topic.includes('结论：后台写入可用。'), 'body preserved')
let receipts = []
for (let i = 0; i < 40 && !receipts.length; i++) { receipts = takeReceipts('s1'); if (!receipts.length) await new Promise((r) => setTimeout(r, 50)) }
assert.equal(receipts.length, 1, 'receipt queued')
assert.ok(receipts[0].path.includes('通用经验-主.md'), 'receipt path')
const rootAfter = fs.readFileSync(rootFile, 'utf8')
assert.ok(rootAfter.includes('\x60topics/通用经验-主.md\x60'), 'existing index row kept')
const log = fs.readFileSync(audit, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
assert.ok(log.some((row) => row.event === 'scheduled'), 'scheduled audit')
assert.ok(log.some((row) => row.event === 'finished' && row.outcome === 'written'), 'written audit')
// Existing-topic update: exercises the async revision path and the second receipt.
fs.writeFileSync(target, '# 通用经验-主\n\n> 说明\n\n## 旧条目（2026-12-01）\n\n旧正文\n', 'utf8')
const ctx2 = {
  on(event, fn) { const list = handlers.get(event) || []; list.push(fn); handlers.set(event, list) },
  logger: { info() {}, warn() {} },
  llm: { async *stream() { yield { type: 'text-delta', index: 0, text: '{"entries":[{"scope":"personal","topic":"通用经验-主.md","title":"新条目二","body":"新正文二","tags":"后台写入、审计"}]}' } } },
}
const runner2 = createBackgroundRunner(ctx2, { delivery: 'background', promptPath: promptFile })
const session2 = { id: 's2', header: { origin: undefined, cwd: path.join(temp, 'project') } }
const emit2 = (event, ...args) => { for (const fn of handlers.get(event) || []) fn(...args) }
emit2('session/event', session2, { type: 'turn/start', data: { turn: 2 } })
emit2('session/event', session2, { type: 'user/message', data: { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '再记一条' }] } } })
emit2('session/event', session2, { type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '好' }] } } })
assert.equal(runner2.schedule({ session: session2, turn: 2, kind: 'routine', cwd: session2.header.cwd, model: { provider: 'fake', model: 'fake' } }), true)
emit2('session/event', session2, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
let updated = false
const deadline2 = Date.now() + 3000
while (Date.now() < deadline2) { if (fs.readFileSync(target, 'utf8').includes('新条目二')) { updated = true; break } await new Promise((r) => setTimeout(r, 50)) }
assert.ok(updated, 'existing topic updated')
const afterUpdate = fs.readFileSync(target, 'utf8')
assert.ok(afterUpdate.includes('旧条目（2026-12-01）'), 'old entry preserved')
let receipts2 = []
for (let i = 0; i < 40 && !receipts2.length; i++) { receipts2 = takeReceipts('s2'); if (!receipts2.length) await new Promise((r) => setTimeout(r, 50)) }
assert.equal(receipts2.length, 1, 'second receipt queued')
console.log('background e2e passed', path.basename(target))
