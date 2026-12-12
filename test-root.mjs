import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-root-'))
process.env.DSH_HOME = path.join(tmp, 'dsh')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })
const { apply, Config } = await import('./root-entry.js')
import { receiptEnabled } from './settings-state.mjs'

const calls = []
const ctx = { settings: { installSection: (...args) => calls.push(args) }, logger: { warn() {} } }
apply(ctx, {})
assert.equal(calls.length, 1, 'installSection called')
const [c, ns, schema, cfg, opts] = calls[0]
assert.equal(ns, 'agent-auto-memory')
const parsed = schema({})
assert.equal(parsed.receipt, true, 'default on')
assert.equal(receiptEnabled(), true)
opts.setSource(() => ({ receipt: false }))
assert.equal(receiptEnabled(), false, 'toggle off')
opts.setSource(() => ({ receipt: true }))
assert.equal(receiptEnabled(), true, 'toggle back on')
const log = path.join(process.env.DSH_HOME, 'logs', 'agent-auto-memory-background.jsonl')
assert.ok(fs.existsSync(log), 'audit written')
const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
assert.ok(rows.some((r) => r.event === 'settings-section' && r.ok === true), 'settings audit ok')
console.log('root-entry tests passed')
