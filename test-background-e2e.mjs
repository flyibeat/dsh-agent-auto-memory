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
const histories = new WeakMap()
function makeSession(id, cwd = path.join(temp, 'project'), events = [], inheritedEventCount = 0) {
  const history = events.slice()
  const session = { id, header: { cwd }, inheritedEventCount, async readEvents(from, to) { return history.slice(from, to) } }
  histories.set(session, history)
  return session
}
function emit(event, session, raw) {
  const events = histories.get(session)
  const accepted = { ...raw, seq: events.length }
  events.push(accepted)
  for (const fn of handlers.get(event) || []) fn(session, accepted)
  return accepted
}
const session = makeSession('s1')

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
const actual = log.find((row) => row.event === 'finished' && row.outcome === 'written')
assert.ok(actual,'written audit')
assert.equal(actual.writtenEntries,1)
assert.deepEqual(actual.actions.map(row=>row.path),['topics/通用经验-主.md','AGENTS.md'],'root refresh is a file action, not a second receipt')
// Existing-topic update: exercises the async revision path and the second receipt.
fs.writeFileSync(target, '# 通用经验-主\n\n> 说明\n\n## 旧条目（2026-12-01）\n\n旧正文\n', 'utf8')
const ctx2 = {
  on(event, fn) { const list = handlers.get(event) || []; list.push(fn); handlers.set(event, list) },
  logger: { info() {}, warn() {} },
  llm: { async *stream() { yield { type: 'text-delta', index: 0, text: '{"entries":[{"scope":"personal","topic":"通用经验-主.md","title":"新条目二","body":"新正文二","tags":"后台写入、审计"}]}' } } },
}
const runner2 = createBackgroundRunner(ctx2, { delivery: 'background', promptPath: promptFile })
const session2 = makeSession('s2')
const emit2 = emit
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

const messages = []
const modelQueue = []
const checkingContext = {
  on: ctx.on, logger: ctx.logger,
  llm: { async *stream(req) {
    messages.push(req.messages[0].content[0].text)
    assert.ok(modelQueue.length, 'unexpected model request')
    yield { type: 'text-delta', text: JSON.stringify(modelQueue.shift()) }
  } },
}
const sessionEvent = (s, type, data) => emit('session/event', s, { type, data })
const begin = (s, turn, text) => {
  sessionEvent(s, 'turn/start', { turn })
  if (text) sessionEvent(s, 'user/message', { message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } })
}
const finish = (s, turn) => sessionEvent(s, 'turn/end', { turn, reason: { kind: 'completed' } })
const request = (r, s, turn) => assert.equal(r.schedule({ session: s, turn, kind: 'routine', cwd: s.header.cwd, model: { provider: 'fake', model: 'fake' } }), true)
async function finished(s, turn) {
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    const row = fs.readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line)).find((line) => line.sessionId === s.id && line.turn === turn && line.event === 'finished')
    if (row) return row
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  assert.fail('background job did not finish')
}

const badCwd = path.join(temp, 'bad-project')
fs.mkdirSync(path.join(badCwd, '.agents'), { recursive: true })
fs.writeFileSync(path.join(badCwd, '.agents', 'topics'), 'not a directory')
const original = makeSession('window', badCwd)
begin(original, 1, 'prior-turn-one'); finish(original, 1)
begin(original, 2, 'prior-turn-two'); finish(original, 2)
const windowRunner = createBackgroundRunner(checkingContext, { receipt: 'none' })
modelQueue.push({ skip: true, reason: 'nothing worth keeping' })
begin(original, 3, 'trigger-turn-three'); request(windowRunner, original, 3)
const boundary = finish(original, 3)
begin(original, 4, 'later-turn-four')
const firstCheck = await finished(original, 3)
assert.equal(firstCheck.outcome, 'no-new')
assert.equal(firstCheck.decision, 'model-skip')
assert.equal(firstCheck.checkedThrough, boundary.seq)
assert.match(messages[0], /prior-turn-one[\s\S]*prior-turn-two[\s\S]*trigger-turn-three/)
assert.doesNotMatch(messages[0], /later-turn-four/)

// A new runner and Session object see the same durable cutoff, not the old buffer.
const resumed = makeSession(original.id, badCwd, histories.get(original))
const reloadedRunner = createBackgroundRunner(checkingContext, { receipt: 'none' })
modelQueue.push({ entries: [{ scope: 'project', topic: 'cannot-write.md', title: 'failed', body: 'not written' }] })
request(reloadedRunner, resumed, 4); finish(resumed, 4)
const failed = await finished(resumed, 4)
assert.equal(failed.outcome, 'error')
assert.equal(failed.errors.length, 1)
assert.equal(failed.checkedThrough, undefined)
assert.match(messages[1], /later-turn-four/)
assert.doesNotMatch(messages[1], /prior-turn-|trigger-turn-three/)

assert.equal(failed.pendingCount, 1)
assert.equal(failed.extractedThrough, histories.get(resumed).at(-1).seq)
const blockedTarget = path.join(badCwd, '.agents', 'topics')
assert.equal(fs.readFileSync(blockedTarget,'utf8'), 'not a directory')
fs.renameSync(blockedTarget, blockedTarget + '.fixture')
fs.mkdirSync(blockedTarget)
modelQueue.push({ skip: true })
begin(resumed, 5, 'retry-turn-five'); request(reloadedRunner, resumed, 5)
const retriedEnd = finish(resumed, 5)
const retried = await finished(resumed, 5)
assert.equal(retried.checkedThrough, retriedEnd.seq)
assert.match(messages[2], /retry-turn-five/)
assert.doesNotMatch(messages[2], /later-turn-four/)
assert.equal(retried.recovered, 1)
assert.match(fs.readFileSync(path.join(blockedTarget,'cannot-write.md'),'utf8'),/not written/)
assert.doesNotMatch(messages[2], /trigger-turn-three/)

begin(resumed, 6, ''); request(reloadedRunner, resumed, 6); finish(resumed, 6)
const empty = await finished(resumed, 6)
assert.equal(empty.outcome, 'skipped')
assert.equal(empty.reasonCode, 'empty-transcript')
assert.equal(empty.checkedThrough, undefined)

assert.equal(messages.length, 3, 'empty windows call no model')

// A fork cannot send inherited text, even on its first check.
const fork = makeSession('fork', badCwd, histories.get(original).slice(0, boundary.seq + 1), boundary.seq + 1)
modelQueue.push({ skip: true })
begin(fork, 4, 'fork-owned-four'); request(reloadedRunner, fork, 4); finish(fork, 4)
await finished(fork, 4)
assert.match(messages[3], /fork-owned-four/)
assert.doesNotMatch(messages[3], /prior-turn-|trigger-turn-three/)

const legacy = makeSession('legacy', badCwd)
begin(legacy, 1, 'historical-legacy-turn'); finish(legacy, 1)
fs.appendFileSync(audit, JSON.stringify({ event: 'finished', sessionId: legacy.id, turn: 1,
  outcome: 'no-new', promptHash: 'old-model-prompt', transcriptChars: 22, reason: '', errors: [], actions: [] }) + '\n')
modelQueue.push({ skip: true })
begin(legacy, 2, 'after-legacy-proof'); request(reloadedRunner, legacy, 2); finish(legacy, 2)
assert.ok(Number.isSafeInteger((await finished(legacy, 2)).checkedThrough))
assert.match(messages[4], /after-legacy-proof/)
assert.doesNotMatch(messages[4], /historical-legacy-turn/)

const unknown = makeSession('unverified', badCwd)
begin(unknown, 1, 'old-unverified'); finish(unknown, 1)
fs.appendFileSync(audit, JSON.stringify({ event: 'finished', sessionId: unknown.id, turn: 1, outcome: 'no-new', actions: [] }) + '\n')
begin(unknown, 2, 'do-not-replay-uncertain-history'); request(reloadedRunner, unknown, 2); finish(unknown, 2)
assert.equal((await finished(unknown, 2)).reasonCode, 'checkpoint-unverified')
assert.equal(messages.length, 5)
console.log('background e2e passed', path.basename(target))
