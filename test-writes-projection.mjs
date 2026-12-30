import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The projection reads the audit log from DSH_HOME; point it at a temporary home first.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-projection-'))
process.env.DSH_HOME = home
fs.mkdirSync(path.join(home, 'logs'), { recursive: true })

const { createWritesDefinition, WRITES_KEY, writesStateSchema } = await import('./writes-projection.mjs')

const audit = path.join(home, 'logs', 'agent-auto-memory-background.jsonl')
const SESSION = 'session-a'

function finished(at, turn, files) {
  return JSON.stringify({ at, event: 'finished', sessionId: SESSION, turn, kind: 'routine', outcome: 'written',
    actions: files.map(([p, op, bytes]) => ({ path: p, topic: p, operation: op, bytes })) })
}

function writeAudit(lines) { fs.writeFileSync(audit, lines.join('\n') + '\n', 'utf8') }

const header = { id: SESSION }
const def = createWritesDefinition({})

test('the key is stable and the definition is well formed', () => {
  assert.equal(WRITES_KEY, 'agentAutoMemoryWrites')
  assert.equal(def.key, WRITES_KEY)
  assert.equal(def.stateVersion, 4, 'invalidate records lacking per-session input cache statistics')
  assert.equal(typeof def.apply, 'function')
  assert.ok(def.wire && typeof def.wire.view === 'function')
})

test('the initial state is empty and schema-valid', () => {
  const state = def.init(header, 0)
  assert.equal(state.sessionId, SESSION)
  assert.deepEqual(state.records, [])
  writesStateSchema.parse(state)
})

test('a turn boundary folds the finished writes of this Session', () => {
  writeAudit([finished('2026-12-13T01:00:00.000Z', 3, [['topics/a.md', 'update', 100]])])
  const state = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: { turn: 3 } })
  assert.equal(state.records.length, 1)
  assert.equal(state.records[0].actions[0].path, 'topics/a.md')
  writesStateSchema.parse(state)
})

test('an unchanged audit file keeps the same reference, so nothing is published', () => {
  const first = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  const second = def.apply(first, { type: 'turn/start', seq: 11, data: {} })
  assert.equal(second, first, 'same reference means zero downstream work')
})

test('a new finished write produces a new reference', () => {
  const first = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  writeAudit([
    finished('2026-12-13T01:00:00.000Z', 3, [['topics/a.md', 'update', 100]]),
    finished('2026-12-13T01:05:00.000Z', 4, [['topics/b.md', 'create', 200]]),
  ])
  const second = def.apply(first, { type: 'turn/start', seq: 12, data: {} })
  assert.notEqual(second, first)
  assert.equal(second.records.length, 2)
})

test('unrelated events do not re-read the audit file', () => {
  const base = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  // A write landing outside a turn boundary stays invisible until the next boundary.
  writeAudit([
    finished('2026-12-13T01:00:00.000Z', 3, [['topics/a.md', 'update', 100]]),
    finished('2026-12-13T01:09:00.000Z', 9, [['topics/c.md', 'update', 300]]),
  ])
  const after = def.apply(base, { type: 'assistant/message', seq: 11, data: {} })
  assert.equal(after, base)
})

test('another Session\'s records never appear', () => {
  writeAudit([
    finished('2026-12-13T01:00:00.000Z', 3, [['topics/a.md', 'update', 100]]),
    JSON.stringify({ at: '2026-12-13T01:01:00.000Z', event: 'finished', sessionId: 'session-b', turn: 1,
      outcome: 'written', actions: [{ path: 'topics/x.md', operation: 'update' }] }),
  ])
  const state = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  assert.equal(state.records.length, 1)
  assert.equal(state.records[0].actions[0].path, 'topics/a.md')
})

test('a missing audit file yields an empty list, never a throw', () => {
  fs.rmSync(audit, { force: true })
  const state = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  assert.deepEqual(state.records, [])
})

test('a check-done record and an inline write both reach the panel', () => {
  fs.writeFileSync(audit, [
    JSON.stringify({ at: '2026-12-13T05:00:00.000Z', event: 'check-done', sessionId: SESSION, turn: 7, outcome: 'no-new', decision: 'inline-check' }),
    JSON.stringify({ at: '2026-12-13T05:01:00.000Z', event: 'inline-write', sessionId: SESSION, tool: 'write_shared_memory', path: 'topics/x.md', bytes: 42, operation: 'update' }),
  ].join('\n') + '\n', 'utf8')
  const state = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  assert.equal(state.records.length, 2)
  // Newest first: the inline write is later than the check.
  assert.equal(state.records[0].kind, 'inline')
  assert.equal(state.records[0].via, 'write_shared_memory')
  assert.equal(state.records[1].kind, 'check')
  assert.equal(state.records[1].outcome, 'no-new')
  writesStateSchema.parse(state)
})

test('a background check that wrote nothing still appears, as a check', () => {
  fs.writeFileSync(audit, JSON.stringify({ at: '2026-12-13T06:00:00.000Z', event: 'finished', sessionId: SESSION,
    turn: 9, kind: 'routine', outcome: 'no-new', decision: 'model-skip', transcriptChars: 50, promptHash: 'fixture',
    actions: [], errors: [], ms: 900 }) + '\n', 'utf8')
  const state = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  assert.equal(state.records.length, 1, 'a no-new check must not be dropped for having no actions')
  assert.equal(state.records[0].kind, 'check')
  assert.equal(state.records[0].outcome, 'no-new')
  writesStateSchema.parse(state)
})

test('the wire view is the records array', () => {
  writeAudit([finished('2026-12-13T01:00:00.000Z', 3, [['topics/a.md', 'update', 100]])])
  const state = def.apply(def.init(header, 0), { type: 'turn/end', seq: 10, data: {} })
  assert.deepEqual(def.wire.view(state), state.records)
})

test('a session without an id never reads the log', () => {
  const state = def.apply(def.init({}, 0), { type: 'turn/end', seq: 10, data: {} })
  assert.deepEqual(state.records, [])
})

function test(name, body) { body(); console.log('ok - ' + name) }
test('failure details survive projection without passing through queue bodies or raw exception text',()=>{
  const row={sessionId:SESSION,at:'2026-01-02',event:'finished',outcome:'partial',writtenEntries:1,pendingCount:1,
    actions:[{path:'topics/ok.md',operation:'update'}],errors:['no-safe-root-blocks'],
    failures:[{scope:'project',topic:'later.md',code:'no-safe-root-blocks',body:'private-text',attempts:1}]}
  writeAudit([JSON.stringify(row)])
  const projected=writesStateSchema.parse(def.apply(def.init(header,0),{type:'turn/end',data:{}}))
  assert.equal(projected.records[0].failures[0].topic,'later.md')
  assert.equal(projected.records[0].reasonCode,'no-safe-root-blocks')
  assert.doesNotMatch(JSON.stringify(projected),/private-text/)
})

test('projection exposes only this session’s counters and never forwards the raw usage object', () => {
  const item = (id, count) => JSON.stringify({ event: 'finished', sessionId: id, outcome: 'unchanged',
    modelAttempts: [{ provider:'route', model:'m', usage: {inputTokens:20, cacheReadTokens:count, trace:'PRIVATE'} }] })
  writeAudit([item('different', 800), item(SESSION, 30)])
  const state = def.apply(def.init(header, 0), { type: 'turn/start', data: {} })
  const view = def.wire.viewSchema.parse(def.wire.view(writesStateSchema.parse(state)))
  assert.equal(view[0].cacheSummary.total.readTokens, 30)
  assert.equal(view[0].cacheSummary.latest.measuredInputTokens, 50)
  assert.equal(view[0].cacheSummary.models[0].model, 'm')
  assert.equal(view[0].cache.requests, 1)
  assert.doesNotMatch(JSON.stringify(state), /PRIVATE|different|800/)
})

console.log('writes projection tests passed')
