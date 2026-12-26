/**
 * 离线单测：回执投递必须发生在本轮 append 边界之外，且第一次 turn 就能拿到。
 * 运行：node test-receipt-delivery.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-deliver-'))
process.env.DSH_HOME = path.join(temp, 'dsh')
process.env.DSH_AGENTS_HOME = path.join(temp, 'agents')
fs.mkdirSync(path.join(process.env.DSH_HOME, 'logs'), { recursive: true })
fs.mkdirSync(process.env.DSH_AGENTS_HOME, { recursive: true })

// 上一个进程留下的回执：新进程第一次 turn/start 就该投递，不等任何一轮结束。
fs.writeFileSync(path.join(process.env.DSH_HOME, 'logs', 'agent-auto-memory-receipts.json'), JSON.stringify({
  s2: [{ path: 'topics/old.md', operation: 'update', bytes: 123, at: Date.now() }],
  s1: [{ path: '.agents/topics/dsh-记忆机制.md', operation: 'update', bytes: 3035, at: Date.now() }],
}), 'utf8')

const { applyCheckpoint } = await import('./checkpoint.mjs')

const handlers = {}
const ctx = {
  sessionProjections: { async register() { return { stateOf() { return undefined } } } },
  on(name, fn) { handlers[name] = fn },
  logger: { warn() {}, info() {} },
}
let notify = true
await applyCheckpoint(ctx, { auditHistoryLimit: 0, receipt: { get: () => notify } })

const injected = []
const agent = {
  session: { id: 's1', header: {} },
  inject(message) {
    // 模拟宿主：在本轮 append 边界内调用会抛错，边界外正常入队。
    if (insideAppend) throw new Error('append reentered while this acceptance boundary is open')
    injected.push(message)
  },
}
let insideAppend = true
assert.ok(handlers['agent/created'], 'agent/created registered')
assert.ok(handlers['session/event'], 'session/event registered')

handlers['agent/created']({ agent })
// 在「append 边界内」派发 turn/start：同步投递必然抛错并被吞掉，这正是 v1.6.1 的缺陷。
handlers['session/event'](agent.session, { type: 'turn/start' })
insideAppend = false
assert.equal(injected.length, 0, 'nothing injected synchronously inside the append')

await new Promise((resolve) => setImmediate(resolve))
await new Promise((resolve) => setImmediate(resolve))
assert.equal(injected.length, 1, 'receipt delivered after the append boundary')
assert.equal(injected[0].source.kind, 'agent-auto-memory-checkpoint-receipt', 'receipt source kind')
assert.ok(injected[0].content[0].text.includes('dsh-记忆机制.md'), 'receipt names the file')

// 同一个 turn/start 不能重复投递：队列已清空。
handlers['session/event'](agent.session, { type: 'turn/start' })
await new Promise((resolve) => setImmediate(resolve))
await new Promise((resolve) => setImmediate(resolve))
assert.equal(injected.length, 1, 'receipt consumed once')

const log = fs.readFileSync(path.join(process.env.DSH_HOME, 'logs', 'agent-auto-memory-background.jsonl'), 'utf8')
  .trim().split('\n').map((line) => JSON.parse(line))
assert.ok(log.some((row) => row.event === 'receipt-injected' && row.count === 1), 'delivery audited')

// 空队列时不该写 receipt-skip：没有待投递的东西就没什么可丢的，
// 否则每轮 turn/start 都会刷一条无意义告警，把真正的丢失埋掉。
assert.equal(log.filter((row) => row.event === 'receipt-skip').length, 0, 'no skip audit for an empty queue')

// A queued notification is not permission to inject after a live opt-out.
const s2 = { id: 's2', header: {} }
handlers['agent/created']({ agent: { ...agent, session: s2 } })
handlers['session/event'](s2, { type:'turn/start' })
notify = false
await new Promise(resolve => setImmediate(resolve))
assert.equal(injected.length, 1)
console.log('receipt delivery tests passed')
