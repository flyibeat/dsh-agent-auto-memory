import assert from 'node:assert/strict'
let spec
globalThis.window = { __ModuleLoader__: { load: (s) => { spec = s } } }
await import('./client.js')
assert.ok(spec && spec.id === 'dsh-agent-auto-memory', 'loader id')
const react = { createElement: (t, p, ...c) => ({ t, p, c }), useState: () => [0, () => {}], useEffect: () => {} }
const ex = spec.factory((name) => { if (name === 'react') return react; throw new Error('unexpected require ' + name) })
assert.equal(ex.name, 'agent-auto-memory-client')
assert.deepEqual(ex.inject, ['slots', 'configForms', 'remote', 'remote.models'])
const registered = []
const form = { getSnapshot: () => ({ status: 'ready', value: { receipt: true } }), subscribe: () => () => {}, set: () => true }
const catalog = { groups: [{ id: 'provider', models: [{ id: 'family/m', reasoning: { efforts: [{ id: 'high' }] } }] }] }
// Desktop Remote methods return RemoteResult, not the bare value returned by the Host service.
let response = { ok: true, value: catalog }
const mutations = []
const background = { ...form, mutate: async (...args) => { mutations.push(args); return args[1] === 12 } }
const ctx = {
  slots: {
    spec: (n) => (n === 'plugins.bundle.config' ? {} : undefined),
    register: (s, c) => { registered.push([s, c]); return () => {} },
    inject: (n, fn) => (['conversation.session.panel.section', 'plugins.detail.section'].includes(n) ? fn() : () => {}),
  },
  remote: { models: { catalog: async () => response } },
  configForms: { get: ns => ({ 'agent-auto-memory-checkpoint': form, 'agent-auto-memory-background': background })[ns] },
}
ex.apply(ctx)
const card = registered.find(([spec]) => spec.name === 'plugins.bundle.config')
assert.ok(card, 'settings card registered')
assert.equal(card[0].key, 'dsh-agent-auto-memory')
assert.equal(typeof card[1], 'function', 'card component')
const binding = card[0].inject()
assert.equal(binding.checkpoint, form)
assert.equal(binding.background, background)
assert.deepEqual(await binding.load(), catalog, 'unwrap the successful models/catalog result')
response = { ok: false, error: { message: 'sensitive diagnostic' }, value: catalog }
await assert.rejects(binding.load(), /catalog-request-failed/)
response = { ok: true, value: {} }
await assert.rejects(binding.load(), /catalog-format/)
response = { ok: true, value: { groups: [{ id: 'broken', models: null }] } }
await assert.rejects(binding.load(), /catalog-format/)
response = { ok: true, value: { groups: [], failures: [{ id: 'offline' }] } }
assert.equal((await binding.load()).failures.length, 1)
response = { ok: true, value: { groups: [], failures: [] } }
assert.deepEqual((await binding.load()).groups, [])
response = { ok: true, value: { ...catalog, failures: [{ id: 'partial' }] } }
const retry = await binding.load()
assert.equal(retry.groups[0].models[0].id, 'family/m')
assert.equal(retry.groups[0].models[0].reasoning.efforts[0].id, 'high')
assert.equal(retry.failures.length, 1)
response = catalog
assert.deepEqual(await binding.load(), catalog, 'accept a direct catalog on an unwrapped host')
assert.equal(await binding.chooseModel(JSON.stringify(['provider', 'family/m']), 12), true)
assert.deepEqual(mutations[0], [[
  { op: 'set', path: ['model'], value: { provider: 'provider', model: 'family/m' } },
  { op: 'set', path: ['reasoningEffort'], value: '' },
], 12])
assert.equal(await binding.chooseModel('', 13), false, 'stale write refusal must reach the caller')
assert.deepEqual(mutations[1][0][0].value, { provider: '', model: '' })
const panel = registered.find(([spec]) => spec.name === 'conversation.session.panel.section')
assert.ok(panel, 'session panel section registered')
assert.equal(panel[0].id, 'agent-auto-memory-writes')
assert.equal(panel[0].label(), '记忆写入')
assert.equal(typeof panel[1], 'function', 'panel component')
// Smoke-render the section with a stub React so a mistake in the view throws here.
const rendered = panel[1]({ sessionId: 'session-smoke' })
assert.ok(rendered === null || typeof rendered === 'object', 'section renders without a session-less throw')
const empty = panel[1]({})
assert.equal(empty, null, 'section renders nothing without a session')
react.useState = () => [{ status: 'ready', records: [
  { kind: 'check', outcome: 'pending', chunksChecked: 2, actions: [] },
  { kind: 'maintenance', outcome: 'optimized', actions: [{ path: 'topics/续卷.md', operation: 'create' }] },
  { kind: 'maintenance', outcome: 'maintenance-blocked', target: 'AGENTS.md', actions: [] },
] }, () => {}]
const states = JSON.stringify(panel[1]({ sessionId: 'session-states' }))
assert.match(states, /已检查 2 块，剩余待续查/)
assert.match(states, /记忆超限，已整理：续卷.md/)
assert.match(states, /无法安全整理，原文未强行压缩/)
assert.doesNotMatch(states, /本轮无需记忆/)
react.useState = () => [{ status:'ready', records:[{ kind:'routine', outcome:'partial', writtenEntries:2, pendingCount:1,
  actions:[{path:'topics/成功.md'}], failures:[{topic:'未写.md',scope:'project',code:'no-safe-root-blocks'}] }] },()=>{}]
const partial = JSON.stringify(panel[1]({ sessionId:'partial' }))
assert.match(partial,/已写入 2 条.*成功.md.*待补写 1 条.*项目.*未写.md.*没有可安全下沉的段落/)
assert.doesNotMatch(partial,/其余失败/)
const history = registered.find(([slot]) => slot.name === 'plugins.detail.section')
assert.equal(history[0].id, 'agent-auto-memory-writes-history')
assert.equal(history[1]({ subject: { kind: 'bundle', pkg: { name: 'unrelated-plugin' } } }), null)
assert.equal(typeof history[1]({ subject: { kind: 'bundle', pkg: { name: 'dsh-agent-auto-memory' } } }).t, 'function')
console.log('client tests passed')
