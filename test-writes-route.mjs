/**
 * 离线单测：会话写入记录的路由与读取。会话面板靠它显示本会话的记忆写入。
 * 运行：node test-writes-route.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-writes-'))
process.env.DSH_HOME = path.join(temp, 'dsh')
const logs = path.join(process.env.DSH_HOME, 'logs')
fs.mkdirSync(logs, { recursive: true })
const audit = path.join(logs, 'agent-auto-memory-background.jsonl')

const rows = [
  { at: '2026-12-12T14:41:33.148Z', event: 'finished', sessionId: 's1', turn: 4, kind: 'routine', outcome: 'written', ms: 3435, model: { provider: 'p', model: 'm' }, actions: [{ topic: 'dsh-记忆机制.md', path: '.agents/topics/dsh-记忆机制.md', operation: 'update', bytes: 3035 }] },
  { at: '2026-12-12T14:42:05.011Z', event: 'finished', sessionId: 's2', turn: 3, kind: 'routine', outcome: 'written', actions: [{ path: 'topics/x.md', operation: 'create', bytes: 12 }] },
  { at: '2026-12-12T14:43:50.442Z', event: 'receipt-taken', sessionId: 's1', count: 3 },
  { at: '2026-12-12T14:44:00.000Z', event: 'finished', sessionId: 's1', turn: 5, kind: 'routine', outcome: 'no-new', decision: 'model-skip', promptHash: 'fixture', transcriptChars: 7, actions: [] },
].map((row) => JSON.stringify(row)).join('\n') + '\n'
fs.writeFileSync(audit, rows, 'utf8')

const { readSessionWrites, readAllWrites, readWritesPage, writesHandler } = await import('./writes-route.mjs')

const s1 = readSessionWrites('s1')
// Two records: the turn-4 write and the turn-5 check that concluded nothing to record.
// The check used to be filtered out for having no actions, which made a working check
// indistinguishable from a session that never checked at all.
assert.equal(s1.length, 2, 'the write and the no-new check of this session')
const written = s1.find((row) => row.kind !== 'check')
const checked = s1.find((row) => row.kind === 'check')
assert.equal(written.turn, 4)
assert.equal(written.actions[0].topic, 'dsh-记忆机制.md')
assert.equal(written.actions[0].bytes, 3035)
assert.equal(checked.turn, 5)
assert.equal(checked.outcome, 'no-new')
assert.deepEqual(checked.actions, [])

assert.equal(readSessionWrites('s2').length, 1, 'other session isolated')
assert.equal(readSessionWrites('s2')[0].actions[0].operation, 'create')
assert.deepEqual(readSessionWrites(''), [], 'empty id yields nothing')
assert.deepEqual(readSessionWrites('unknown'), [], 'unknown id yields nothing')

const body = { written: null }
const res = {
  writeHead(status, headers) { body.status = status; body.headers = headers },
  end(text) { body.written = JSON.parse(text) },
}
writesHandler({ url: '/plugins/dsh-agent-auto-memory/writes?sessionId=s1' }, res)
assert.equal(body.status, 200)
assert.equal(body.headers['cache-control'], 'no-store')
assert.equal(body.written.count, 2, 'the write and the no-new check')
const servedWrite = body.written.records.find((row) => row.kind !== 'check')
assert.equal(servedWrite.actions[0].path, '.agents/topics/dsh-记忆机制.md')

writesHandler({ url: '/plugins/dsh-agent-auto-memory/writes?sessionId=s9' }, res)
assert.equal(body.written.count, 0, 'no records for an idle session')

// The plugin page's list: every Session, newest first, each record naming its Session.
const all = readAllWrites(30)
assert.equal(all.length, 3, 'the two writes and the no-new check across both Sessions')
assert.deepEqual(all.map(r => r.turn), [5, 3, 4], 'newest first across all returned rows')
assert.equal(all.every((row) => typeof row.sessionId === 'string' && row.sessionId), true, 'each record names its Session')
assert.equal(all.some((row) => row.sessionId === 's2'), true, 'records from another Session are included')

// The handler serves that list when asked, and still filters when given a Session.
writesHandler({ url: '/plugins/dsh-agent-auto-memory/writes?all=1&limit=30' }, res)
assert.equal(body.written.scope, 'all')
assert.equal(body.written.count, 3)
assert.equal(body.written.nextBefore, null)

// Reclassify the old false positives without rewriting the audit.
const outcomes = [
  { outcome: 'no-new', reason: 'empty-transcript', transcriptChars: 0 },
  { outcome: 'no-new', errors: ['write failed'] },
  { outcome: 'no-new', transcriptChars: 50, promptHash: 'fixture' },
  { outcome: 'no-new', transcriptChars: 50, promptHash: 'fixture', reason: '' },
  { outcome: 'partial', errors: ['second write failed'], actions: [{ path: 'topics/committed.md', operation: 'create' }] },
].map((r, turn) => ({ event: 'finished', sessionId: 'outcomes', actions: [], turn, ...r }))
fs.appendFileSync(audit, outcomes.map(r => JSON.stringify(r)).join('\n') + '\n')
assert.deepEqual(readSessionWrites('outcomes').map(r => r.outcome), ['partial', 'no-new', 'unverified', 'error', 'skipped'])
assert.equal(readSessionWrites('outcomes').at(-1).reasonCode, 'empty-transcript')

// The exact old test fingerprint is filtered; other Session IDs and the same path stay valid.
const legacy = { event: 'inline-write', tool: 'write_project_memory', sessionId: 'main',
  root: path.join(temp, 'amem-project-dummy'), path: '.agents/topics/工具写.md', bytes: 7, operation: 'create' }
const history = [legacy, { ...legacy, sessionId: 'im:legitimate' },
  ...Array.from({ length: 65 }, (_, i) => ({ event: 'inline-write', sessionId: 'p', path: 'topics/t' + i + '.md', turn: i }))]
fs.writeFileSync(audit, history.map(r => JSON.stringify(r)).join('\n') + '\n')
writesHandler({ url: '/plugins/dsh-agent-auto-memory/writes?all=1' }, res)
const first = body.written
assert.equal(first.count, 30)
assert.deepEqual(first.records.map(r => r.turn), Array.from({ length: 30 }, (_, i) => 64 - i))
const nextBefore = first.nextBefore
assert.ok(Number.isSafeInteger(nextBefore))
fs.appendFileSync(audit, JSON.stringify({ event: 'inline-write', sessionId: 'p', path: 'topics/live.md', turn: 65 }) + '\n')
writesHandler({ url: '/plugins/dsh-agent-auto-memory/writes?all=1&before=' + nextBefore }, res)
const second = body.written
assert.deepEqual(second.records.map(r => r.turn), Array.from({ length: 30 }, (_, i) => 34 - i), 'append did not move the cursor')
const third = readWritesPage(30, second.nextBefore)
assert.deepEqual(third.records.map(r => r.turn ?? r.sessionId), [4, 3, 2, 1, 0, 'im:legitimate'])
assert.equal(third.nextBefore, null)
assert.ok(fs.readFileSync(audit, 'utf8').includes('amem-project-dummy'), 'do not delete the original audit rows')
writesHandler({ url: '/plugins/dsh-agent-auto-memory/writes?all=1&before=0', }, res)
assert.equal(body.status, 400)

// Cache summaries cover model attempts, not pages, actions or just the winning model.
const sample = (sessionId, modelAttempts) => JSON.stringify({ event: 'finished', sessionId, outcome: 'unchanged', modelAttempts })
const use = (provider, usage) => ({ provider, model: 'shared-name', usage })
const usageHistory = [
  sample('one', [{provider:'legacy', model:'pre-upgrade'}]),
  sample('one', [use('route-a', { inputTokens: 0, cacheReadTokens: 10, unsafe: 'DO NOT COPY' })]),
  'not JSON',
  sample('two', [use('route-a', { inputTokens: 50, cacheReadTokens: 50 })]),
  sample('one', [use('route-a', { inputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 10 }), use('route-b', null)]),
  sample('one', [use('route-b', { inputTokens: 5, outputTokens: 10 })]),
  JSON.stringify({ event:'inline-write',sessionId:'one', path:'topics/test.md', operation:'update', modelAttempts:[use('other', {inputTokens:1,cacheReadTokens:50})] }),
]
fs.writeFileSync(audit, usageHistory.join('\n') + '\n')
const one = readSessionWrites('one', 1)
assert.equal(one[0].kind, 'inline')
const stats = one[0].cacheSummary
assert.deepEqual(stats.total, {requests:4, measured:2, readTokens:10, measuredInputTokens:100})
assert.equal(stats.models.length, 2)
assert.deepEqual(stats.models.map(r => [r.provider, r.requests, r.measured]), [['route-a', 2, 2], ['route-b', 2, 0]])
assert.equal(stats.latest.provider, 'route-b')
assert.equal(stats.latest.measured, 0, 'missing cache read is unknown, not a zero or a previous success')
assert.equal(readSessionWrites('two')[0].cacheSummary.total.measuredInputTokens, 100)
assert.equal(readSessionWrites('one')[2].cache.measured, 1, 'zero hits were explicitly reported')
assert.equal(readSessionWrites('one').at(-1).cache, undefined)
writesHandler({ url: '/plugins/dsh-agent-auto-memory/writes?all=1&limit=1' }, res)
assert.equal(body.written.count, 1)
assert.deepEqual(body.written.cacheSummary.total, {requests:5, measured:3, readTokens:60, measuredInputTokens:200})
assert.doesNotMatch(JSON.stringify(body.written), /DO NOT COPY/)
assert.equal(readWritesPage(1, body.written.nextBefore).cacheSummary, undefined)
fs.writeFileSync(audit, sample('one',[use('bad', {inputTokens: 0, cacheReadTokens: 0}), use('bad', {inputTokens: 2, cacheReadTokens: -7}), use('bad', {inputTokens: Number.MAX_SAFE_INTEGER,cacheReadTokens:1})]))
assert.equal(readSessionWrites('one')[0].cacheSummary.total.measured, 0, 'invalid/empty denominators stay unknown')
assert.equal(readSessionWrites('two').length, 0, 'rotation must not retain stale totals')

console.log('writes route tests passed')
