import assert from 'node:assert/strict'
const mod = await import('./root-entry.js')
assert.equal(mod.name, 'agent-auto-memory-root')
assert.equal(typeof mod.apply, 'function')
mod.apply({}, {})
console.log('root-entry tests passed')
