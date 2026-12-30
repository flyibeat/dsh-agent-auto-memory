import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Config } from './background-entry.js'
import { createBackgroundRunner } from './background.mjs'
import { decide, modelPlan } from './model-policy.mjs'
import { readSessionWrites } from './writes-route.mjs'

const sessionModel = { provider: 'session', model: 'family/model' }
const fixed = { provider: 'preferred', model: 'family/model' }
const ok = { skip: true }
const good = { title: '标题', body: '可靠的约定', topic: '约定.md', scope: 'personal', tags: '约定' }
const failed = () => Object.assign(new Error('DO NOT LOG THIS RESPONSE'), { status: 429 })

// Only the LLM and Host services are doubles. The scheduler, cursor, settings schema and disk audit are real.
function setup(t, config = {}, { current = sessionModel, parts = ['一条离线材料'], responses = [ok] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'amem-model-'))
  const dirs = ['DSH_HOME', 'DSH_AGENTS_HOME']
  const before = dirs.map(k => process.env[k])
  for (const key of dirs) { process.env[key] = join(root, key); mkdirSync(process.env[key]) }
  t.after(() => {
    dirs.forEach((key, i) => { if (before[i] === undefined) delete process.env[key]; else process.env[key] = before[i] })
    rmSync(root, { recursive: true, force: true })
  })
  const audit = join(process.env.DSH_HOME, 'logs', 'agent-auto-memory-background.jsonl')
  const calls = [], settings = []
  const events = parts.map((text, seq) => ({ seq, type: 'user/message', data: {
    message: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
  } }))
  const end = { seq: events.length, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
  events.push(end)
  const session = { id: 'isolated', header: {}, async readEvents(a, b) { return events.slice(a, b) } }
  let fire
  const runner = createBackgroundRunner({
    on(event, fn) { if (event === 'session/event') fire = fn },
    settings: { async update(ns, patch) { settings.push([ns, patch]) } },
    llm: {
      async resolveModelInfo() { return { reasoning: { efforts: [{ id: 'medium' }] } } },
      async *stream(req) {
        calls.push(req)
        const response = responses.shift()
        if (response instanceof Error) throw response
        if (typeof response === 'function') { yield* response(req); return }
        yield { type: 'text-delta', text: typeof response === 'string' ? response : JSON.stringify(response) }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }, { autoMaintain: false, receipt: 'none', ...config })
  assert.ok(runner.schedule({ session, turn: 1, kind: 'routine', model: current }))
  async function run() {
    fire(session, end)
    const deadline = Date.now() + 3000
    while (Date.now() < deadline) {
      const logs = readFileSync(audit, 'utf8').trim().split('\n').map(JSON.parse)
      const report = logs.find(r => r.event === 'finished')
      if (report) return report
      await delay(5)
    }
    assert.fail('no final audit')
  }
  return { root, calls, settings, run, end, audit }
}

test('volatile Host config preserves legacy options and round-trips a complete model choice', () => {
  const defaults = Config({})
  assert.deepEqual(modelPlan(defaults, sessionModel).preferred, sessionModel)
  assert.equal(defaults.fallbackToSession.get(), true)
  assert.equal(defaults.stableSessionId.get(), true)
  assert.equal(Config({ stableSessionId: false }).stableSessionId.get(), false)
  const record = { model: fixed, reasoningEffort: 'medium', fallbackToSession: false, lastModel: 'sample' }
  const saved = Config({ ...record, maxEntries: 3 })
  assert.equal(saved.maxEntries.get(), 3)
  assert.equal(modelPlan(Config({modelTimeoutMs: 4567}), sessionModel).timeoutMs, 4567)
  assert.equal(defaults.dryRun.get(), false)
  assert.equal(defaults.autoMaintain.get(), true)
  assert.equal(defaults.hotLimit.get(), 48)
  assert.equal(defaults.isolateDays.get(), 180)
  const plain = Object.fromEntries(Object.keys(record).map(key => {
    assert.equal(Config.dict[key].meta.volatile, true)
    return [key, saved[key].get()]
  }))
  assert.deepEqual(plain, record)
  const restart = modelPlan(Config(JSON.parse(JSON.stringify(plain))), sessionModel)
  assert.deepEqual(restart.preferred, fixed)
  assert.equal(restart.effort, 'medium')
  assert.equal(restart.allowFallback, false)
})

test('usage is one sanitized snapshot per attempt, including the failed route, not per stream event', async t => {
  const partial = { inputTokens: 120, cacheWriteTokens: 10, cacheReadTokens: 0, outputTokens: 3 }
  const final = { inputTokens: 10, cacheReadTokens: 90, outputTokens: 20 }
  const f = setup(t, { model: fixed }, { responses: [
    async function* () {
      yield { type: 'usage', usage: { ...partial, trace: 'PRIVATE USAGE' } }
      throw failed()
    },
    async function* () {
      yield { type: 'usage', usage: { inputTokens: 1, cacheReadTokens: 5 } }
      yield { type: 'usage', usage: { ...final, extra: 'PRIVATE USAGE' } }
      yield { type: 'text-delta', text: JSON.stringify(ok) }
      yield { type: 'finish', reason: { kind: 'stop' }, usage: { inputTokens: 999 } }
    },
  ] })
  const r = await f.run()
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0].sessionId, f.calls[1].sessionId)
  assert.deepEqual(r.modelAttempts.map(a => a.usage), [partial, final])
  assert.doesNotMatch(readFileSync(f.audit, 'utf8'), /PRIVATE USAGE|DO NOT LOG/)
})

test('invalid usage does not fail an extraction or trigger a second model request', async t => {
  const f = setup(t, { model: fixed }, { responses: [async function* () {
    yield { type: 'usage', usage: { inputTokens: -3, cacheReadTokens: 2 } }
    yield { type: 'text-delta', text: JSON.stringify(ok) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }] })
  const r = await f.run()
  assert.equal(r.modelAttempts[0].usage, null)
  assert.equal(r.outcome, 'no-new')
  assert.equal(f.calls.length, 1)
})

test('model discovery failures do not count as inference usage', async () => {
  const report = {}
  const llm = { async resolveModelInfo() { throw failed() }, async *stream() {
    yield { type: 'text-delta', text: JSON.stringify(ok) }
    yield { type: 'finish', reason: { kind: 'stop' }, usage: { inputTokens: 10, cacheReadTokens: 0 } }
  } }
  await decide(llm, modelPlan({ model: fixed, reasoningEffort: 'medium' }, sessionModel), {}, JSON.parse, report)
  assert.equal(report.modelAttempts.length, 2)
  assert.ok(!Object.hasOwn(report.modelAttempts[0], 'usage'))
  assert.deepEqual(report.modelAttempts[1].usage, { inputTokens: 10, cacheReadTokens: 0 })
})

test('no override follows the actual session and does not copy its chat effort', async t => {
  const f = setup(t, {}, { current: { ...sessionModel, reasoningEffort: 'other' } })
  const job = await f.run()
  assert.equal(f.calls.length, 1)
  assert.equal(f.calls[0].reasoningEffort, undefined)
  assert.deepEqual(job.model, sessionModel)
  assert.equal(job.modelFallback, false)
  assert.equal(job.fallback, true, 'built-in prompt is unrelated to model fallback')
  assert.equal(job.checkedThrough, f.end.seq)
})

test('preferred model and effort are read at schedule time; subsequent live changes do not affect that job', async t => {
  let value = fixed
  const f = setup(t, { model: { get: () => value }, reasoningEffort: { get: () => 'medium' } })
  value = sessionModel
  const job = await f.run()
  assert.deepEqual(job.preferredModel, fixed)
  assert.deepEqual(job.model, fixed)
  assert.equal(f.calls[0].reasoningEffort, 'medium')
  assert.equal(f.calls.length, 1)
  assert.match(f.settings[0][1].lastModel, /preferred\/family\/model/)
})

test('a stale effort is not sent to an unsupported session route', async t => {
  const f = setup(t, { reasoningEffort: 'old' })
  const job = await f.run()
  assert.equal(f.calls[0].reasoningEffort, undefined)
  assert.equal(job.modelAttempts[0].unsupportedEffort, 'old')
})

for (const [label, output, expected] of [
  ['exception', failed(), 'rate-limit'],
  ['unavailable', new Error('DO NOT LOG THIS RESPONSE'), 'unavailable'],
  ['malformed body', 'DO NOT LOG THIS RESPONSE', 'invalid-output'],
  ['no decision', {}, 'invalid-output'],
  ['contradictory decision', { skip: true, entries: [good] }, 'invalid-output'],
  ['invalid scope', { entries: [{ ...good, scope: 'unknown' }] }, 'invalid-output'],
  ['invalid body type', { entries: [{ ...good, body: {} }] }, 'invalid-output'],
  ['entry limit', { entries: Array(9).fill(good) }, 'invalid-output'],
  ['invalid entry after valid entry', { entries: [good, { ...good, topic: '../unsafe.md' }] }, 'invalid-output'],
  ['truncated success', function* () { yield { type: 'text-delta', text: '{"skip":true}' }; yield { type: 'finish', reason: { kind: 'max-tokens' } } }, 'invalid-output'],
  ['terminal error after valid JSON', function* () {
    yield { type: 'text-delta', text: '{"skip":true}' }
    yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'DO NOT LOG THIS RESPONSE' } } }
  }, 'rate-limit'],
]) {
  test(label + ': one fallback with the identical chunk, no inherited effort or unsafe logs', async t => {
    const f = setup(t, Config({ model: fixed, reasoningEffort: 'medium' }), { responses: [output, ok] })
    const job = await f.run()
    assert.deepEqual(f.calls.map(r => r.provider), ['preferred', 'session'])
    assert.deepEqual(f.calls[0].messages, f.calls[1].messages)
  assert.equal(f.calls[0].sessionId, f.calls[1].sessionId)
  assert.notEqual(f.calls[0].sessionId, 'isolated')
    assert.equal(f.calls[1].reasoningEffort, undefined)
    assert.deepEqual(job.preferredModel, fixed)
    assert.deepEqual(job.model, sessionModel)
    assert.equal(job.modelFallback, true)
    assert.equal(job.modelFallbackReason, expected)
    assert.equal(job.checkedThrough, f.end.seq)
    assert.equal(job.actions.length, 0)
    assert.equal(existsSync(join(process.env.DSH_AGENTS_HOME, 'topics', '约定.md')), false)
    assert.doesNotMatch(readFileSync(f.audit, 'utf8'), /DO NOT LOG THIS RESPONSE/)
    assert.equal(readSessionWrites('isolated')[0].modelFallbackReason, expected)
  })
}

test('the deadline aborts a hung stream; its late result cannot write', async t => {
  async function* hung({ signal }) {
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    yield { type: 'text-delta', text: JSON.stringify({ entries: [good] }) }
  }
  const f = setup(t, { model: fixed, modelTimeoutMs: 30 }, { responses: [hung, ok] })
  const job = await f.run()
  assert.equal(job.modelFallbackReason, 'timeout')
  assert.ok(f.calls[0].signal.aborted)
  assert.equal(f.calls.length, 2)
  assert.equal(job.outcome, 'no-new')
})

for (const [name, config, current, responses, count] of [
  ['same route', { model: sessionModel }, sessionModel, [failed()], 1],
  ['fallback off', Config({ model: fixed, fallbackToSession: false }), sessionModel, [failed()], 1],
  ['no current route', { model: fixed }, null, [failed()], 1],
  ['no route', {}, null, [], 0],
  ['both fail', { model: fixed }, sessionModel, [failed(), failed()], 2],
  ['cancelled', { model: fixed }, sessionModel, [function* () { yield { type: 'finish', reason: { kind: 'aborted' } } }], 1],
]) {
  test(name + ': no extra call or cursor advancement', async t => {
    const f = setup(t, config, { current, responses })
    const job = await f.run()
    assert.equal(job.outcome, 'error')
    assert.equal(f.calls.length, count)
    assert.equal(job.checkedThrough, undefined)
    if (count === 2) {
      const row = readSessionWrites('isolated')[0]
      assert.equal(row.modelRequestFailed, true)
      assert.equal(row.provider, sessionModel.provider)
    }
    assert.doesNotMatch(readFileSync(f.audit, 'utf8'), /DO NOT LOG THIS RESPONSE/)
  })
}

test('a queued check freezes the gateway switch; custom prompt changes wait until the next check', async t => {
  const stableSessionId = { enabled: true, get() { return this.enabled } }
  const config = { stableSessionId, maxTranscriptChars: 16 }
  const old = process.env.DSH_HOME
  const responses = [async function* () {
    writeFileSync(template, 'replacement', 'utf8')
    yield { type: 'text-delta', text: JSON.stringify(ok) }
  }, ok]
  const fixture = setup(t, config, { parts: ['a'.repeat(11), 'b'.repeat(11)], responses })
  assert.notEqual(process.env.DSH_HOME, old)
  const dir = join(process.env.DSH_HOME, 'skills', 'agent-auto-memory', 'references')
  mkdirSync(dir, { recursive: true })
  const template = join(dir, 'background-extract-prompt.md')
  writeFileSync(template, 'custom instructions', 'utf8')
  stableSessionId.enabled = false
  const r = await fixture.run()
  assert.equal(r.chunksChecked, 2)
  assert.ok(fixture.calls.every(req => req.system === 'custom instructions' && req.sessionId))
})

test('a write failure is never a reason to send the material to another model', async t => {
  const f = setup(t, { model: fixed }, { responses: [{ entries: [{ ...good, scope: 'project' }] }] })
  const job = await f.run()
  assert.equal(job.outcome, 'error')
  assert.equal(job.checkedThrough, undefined)
  assert.equal(job.modelFallback, false)
  assert.equal(f.calls.length, 1)
  assert.match(job.errors[0], /project-root-not-found/)
})

test('a multi-chunk job has one extra attempt total; subsequent chunks stay on session', async t => {
  const f = setup(t, { model: fixed, maxTranscriptChars: 18 }, {
    parts: ['a'.repeat(14), 'b'.repeat(14), 'c'.repeat(14)], responses: [ok, failed(), ok, ok],
  })
  const job = await f.run()
  assert.deepEqual(f.calls.map(call => call.provider), ['preferred', 'preferred', 'session', 'session'])
  assert.deepEqual(job.modelAttempts.map(a => a.chunk), [1, 2, 2, 3])
  assert.equal(new Set(f.calls.map(call => call.sessionId)).size, 1)
  assert.equal(new Set(f.calls.map(call => call.system)).size, 1)
  assert.equal(job.chunksChecked, 3)
  assert.equal(job.checkedThrough, f.end.seq)
})

test('a valid fallback writes once and reports the route separately from prompt fallback', async t => {
  const f = setup(t, { model: fixed }, { responses: [failed(), { entries: [good] }] })
  writeFileSync(join(process.env.DSH_AGENTS_HOME, 'AGENTS.md'), '# 记忆\n\n## 主题索引\n\n| 主题 | 文件 | 关键词 |\n|---|---|---|\n')
  const job = await f.run()
  assert.equal(job.outcome, 'written')
  assert.equal(job.checkedThrough, f.end.seq)
  assert.equal(f.calls.length, 2)
  assert.equal(readFileSync(join(process.env.DSH_AGENTS_HOME, 'topics', good.topic), 'utf8').split(good.body).length, 2)
  assert.ok(f.settings.some(([ns, patch]) => ns === 'agent-auto-memory-checkpoint' && patch.lastWrite))
  assert.ok(f.settings.some(([ns, patch]) => ns === 'agent-auto-memory-background' && patch.lastModel.includes('回退')))
})
