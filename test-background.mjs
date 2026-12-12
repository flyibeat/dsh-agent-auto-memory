import assert from 'node:assert/strict'
import { createBackgroundRunner, parseDecision, planEntry } from './background.mjs'

const ctx = { on() {}, logger: { info() {}, warn() {} } }
const runner = createBackgroundRunner(ctx, { delivery: 'background', promptPath: 'X:/missing.md' })
const main = { id: 's1', header: { origin: undefined, cwd: 'D:/DSH_Data/skillhub' } }
const child = { id: 's2', header: { origin: 'subagent', cwd: 'D:/DSH_Data/skillhub' } }
assert.equal(runner.schedule({ session: main, turn: 3, kind: 'explicit', cwd: main.header.cwd, model: { provider: 'p', model: 'm' } }), true)
assert.equal(runner.schedule({ session: child, turn: 3, kind: 'explicit', cwd: child.header.cwd }), false)

assert.deepEqual(parseDecision('{"skip":true,"reason":"nothing"}'), { skip: true, reason: 'nothing' })
const fenced = parseDecision('\x60\x60\x60json\n{"entries":[{"title":"a","body":"b","topic":"c.md","tags":"x"}]}\n\x60\x60\x60')
assert.equal(fenced.entries.length, 1)
assert.throws(() => planEntry({ title: 'a', body: 'b', topic: '../x.md' }), /topic/)
assert.throws(() => planEntry({ title: '', body: 'b', topic: 'c.md' }), /title/)
assert.equal(planEntry({ title: 'a', body: 'b', topic: 'c.md' }).scope, 'personal')
assert.equal(planEntry({ title: 'a', body: 'b', topic: 'c.md', scope: 'project' }).scope, 'project')
console.log('background tests passed')
