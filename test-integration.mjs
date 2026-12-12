import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
// 组合接线会 apply 后台组件，它会把 loaded 写进真实 DSH_HOME 的审计日志；先指向临时目录。
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-integration-'))
process.env.DSH_HOME = path.join(temp, 'dsh')
process.env.DSH_AGENTS_HOME = path.join(temp, 'agents')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })
fs.mkdirSync(process.env.DSH_AGENTS_HOME, { recursive: true })
const { apply } = await import('./index.js')

function context() {
  const handlers = new Map()
  const tools = new Map()
  return {
    logger: { info() {}, warn() {}, debug() {} },
    sessionProjections: { async register() { return { stateOf() { throw new Error("not used in registration test") } } } },
    tools: {
      register(value) {
        tools.set(value.name, value)
        return () => { tools.delete(value.name) }
      },
    },
    on(name, fn) {
      if (!handlers.has(name)) handlers.set(name, [])
      handlers.get(name).push(fn)
    },
    state: () => ({ handlers, tools }),
  }
}

const both = context()
await apply(both, {})
assert(both.state().handlers.has('agent/turn-stopping'))
assert(both.state().tools.has('write_shared_memory'))
assert(both.state().tools.has('write_shared_memory_pair'))

const writerOnly = context()
await apply(writerOnly, { checkpoint: { enabled: false } })
assert(!writerOnly.state().handlers.has('agent/turn-stopping'))
assert(writerOnly.state().tools.has('write_shared_memory'))
assert(writerOnly.state().tools.has('write_shared_memory_pair'))

const checkOnly = context()
await apply(checkOnly, { writer: { enabled: false } })
assert(checkOnly.state().handlers.has('agent/turn-stopping'))
assert.equal(checkOnly.state().tools.size, 0)

console.log(JSON.stringify({ ok: true, both: true, checkpointOnly: true, writerOnly: true, tools: [...both.state().tools.keys()] }))
