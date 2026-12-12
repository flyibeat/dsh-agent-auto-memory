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
  slots: { spec: (n) => (n === 'plugins.bundle.config' ? {} : undefined), register: (s, c) => { registered.push([s, c]); return () => {} } },
  configForms: { get: () => form, describe: () => ({ getSnapshot: () => ({ view: { namespaces: [] } }) }) },
}
ex.apply(ctx)
assert.equal(registered.length, 1, 'one registration')
assert.equal(registered[0][0].name, 'plugins.bundle.config')
assert.equal(registered[0][0].key, 'dsh-agent-auto-memory')
assert.equal(typeof registered[0][1], 'function', 'component')
console.log('client tests passed')
