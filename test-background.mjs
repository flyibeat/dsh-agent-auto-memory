import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-unit-'))
process.env.DSH_HOME = path.join(temp, 'dsh')
process.env.DSH_AGENTS_HOME = path.join(temp, 'agents')
fs.mkdirSync(process.env.DSH_HOME, { recursive: true })
fs.mkdirSync(process.env.DSH_AGENTS_HOME, { recursive: true })
import { createBackgroundRunner, parseDecision, planEntry } from './background.mjs'

const ctx = { on() {}, logger: { info() {}, warn() {} } }
const runner = createBackgroundRunner(ctx, { delivery: 'background', promptPath: path.join(temp, 'missing.md') })
const main = { id: 's1', header: { origin: undefined, cwd: path.join(temp, 'project') } }
const child = { id: 's2', header: { origin: 'subagent', cwd: path.join(temp, 'project') } }
assert.equal(runner.schedule({ session: main, turn: 3, kind: 'explicit', cwd: main.header.cwd, model: { provider: 'p', model: 'm' } }), true)
assert.equal(runner.schedule({ session: child, turn: 3, kind: 'explicit', cwd: child.header.cwd }), false)

assert.deepEqual(parseDecision('{"skip":true,"reason":"nothing"}'), { skip: true, reason: 'nothing' })
const fenced = parseDecision('\x60\x60\x60json\n{"entries":[{"title":"a","body":"b","topic":"c.md","tags":"x"}]}\n\x60\x60\x60')
assert.equal(fenced.entries.length, 1)
for (const text of ['{}', '[]', '{"entries":[]}', '{"skip":false}']) assert.throws(() => parseDecision(text), /后台模型/)
assert.throws(() => planEntry({ title: 'a', body: 'b', topic: '../x.md' }), /topic/)
assert.throws(() => planEntry({ title: '', body: 'b', topic: 'c.md' }), /title/)
assert.equal(planEntry({ title: 'a', body: 'b', topic: 'c.md' }).scope, 'personal')
assert.equal(planEntry({ title: 'a', body: 'b', topic: 'c.md', scope: 'project' }).scope, 'project')
console.log('background tests passed')
