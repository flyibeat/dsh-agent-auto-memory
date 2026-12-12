import assert from 'node:assert/strict'
import { apply, Config } from './root-entry.js'
import { receiptEnabled } from './settings-state.mjs'

const calls = []
const ctx = { settings: { installSection: (...args) => calls.push(args) }, logger: { warn() {} } }
apply(ctx, {})
assert.equal(calls.length, 1, 'installSection called')
const [c, ns, schema, cfg, opts] = calls[0]
assert.equal(ns, 'agent-auto-memory')
assert.equal(cfg.receipt, undefined)
const parsed = schema({})
assert.equal(parsed.receipt, true, 'default on')
assert.equal(receiptEnabled(), true)
opts.setSource(() => ({ receipt: false }))
assert.equal(receiptEnabled(), false, 'toggle off')
opts.setSource(() => ({ receipt: true }))
assert.equal(receiptEnabled(), true, 'toggle back on')
console.log('root-entry tests passed')
