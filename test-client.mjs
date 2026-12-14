import assert from 'node:assert/strict'
let spec
globalThis.window = { __ModuleLoader__: { load: (s) => { spec = s } } }
await import('./client.js')
assert.ok(spec && spec.id === 'dsh-agent-auto-memory', 'loader id')
const react = { createElement: (t, p, ...c) => ({ t, p, c }), useState: () => [0, () => {}], useEffect: () => {} }
const ex = spec.factory((name) => { if (name === 'react') return react; throw new Error('unexpected require ' + name) })
assert.equal(ex.name, 'agent-auto-memory-client')
assert.deepEqual(ex.inject, ['slots', 'configForms'])
const registered = []
const form = { getSnapshot: () => ({ status: 'ready', value: { receipt: true } }), subscribe: () => () => {}, set: () => true }
const ctx = {
  slots: {
    spec: (n) => (n === 'plugins.bundle.config' ? {} : undefined),
    register: (s, c) => { registered.push([s, c]); return () => {} },
    inject: (n, fn) => (['conversation.session.panel.section', 'plugins.detail.section'].includes(n) ? fn() : () => {}),
  },
  configForms: { get: () => form, describe: () => ({ getSnapshot: () => ({ view: { namespaces: [] } }) }) },
}
ex.apply(ctx)
const card = registered.find(([spec]) => spec.name === 'plugins.bundle.config')
assert.ok(card, 'settings card registered')
assert.equal(card[0].key, 'dsh-agent-auto-memory')
assert.equal(typeof card[1], 'function', 'card component')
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
const history = registered.find(([slot]) => slot.name === 'plugins.detail.section')
assert.equal(history[0].id, 'agent-auto-memory-writes-history')
assert.equal(history[1]({ subject: { kind: 'bundle', pkg: { name: 'unrelated-plugin' } } }), null)
assert.equal(typeof history[1]({ subject: { kind: 'bundle', pkg: { name: 'dsh-agent-auto-memory' } } }).t, 'function')
console.log('client tests passed')
