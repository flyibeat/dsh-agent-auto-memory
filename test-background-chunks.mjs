import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { createBackgroundRunner } from './background.mjs'
import { readSessionWrites } from './writes-route.mjs'

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-chunks-'))
  const saved = Object.fromEntries(['DSH_HOME', 'DSH_AGENTS_HOME'].map(k => [k, process.env[k]]))
  process.env.DSH_HOME = path.join(temp, 'dsh')
  process.env.DSH_AGENTS_HOME = path.join(temp, 'memory')
  fs.mkdirSync(process.env.DSH_AGENTS_HOME)
  const logfile = path.join(process.env.DSH_HOME, 'logs', 'agent-auto-memory-background.jsonl')
  t.after(() => {
    fs.rmSync(temp, { recursive: true, force: true })
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  })
  const inputs = []
  const outputs = []
  function runner(config = {}) {
    let fire
    const r = createBackgroundRunner({
      on(event, listener) { if (event === 'session/event') fire = listener },
      logger: { warn() {} },
      llm: { async *stream(req) {
        const text = req.messages[0].content[0].text.split('\n\n现有主题索引：\n')[0].slice('会话材料：\n'.length)
        inputs.push(text)
        if (outputs.length) {
          const value = outputs.shift()
          if (value instanceof Error) throw value
          yield { type: 'text-delta', text: JSON.stringify(value) }
        } else yield { type: 'text-delta', text: '{"skip":true}' }
      } },
    }, { autoMaintain: false, receipt: 'none', ...config })
    return { ...r, fire }
  }
  function makeSession(id, source = [], inheritedEventCount = 0) {
    const history = structuredClone(source)
    const session = { id, header: { cwd: temp }, inheritedEventCount, async readEvents(from, to) { return history.slice(from, to) } }
    return { session, history }
  }
  function event(f, type, data) {
    const row = { seq: f.history.length, type, data }
    f.history.push(row)
    return row
  }
  function user(f, text, kind = 'user') {
    return event(f, 'user/message', { message: { source: { kind }, content: [{ type: 'text', text }] } })
  }
  function end(f, r, turn) {
    const e = event(f, 'turn/end', { turn, reason: { kind: 'completed' } })
    if (r) {
      assert.equal(r.schedule({ session: f.session, turn, cwd: temp, model: { provider: 'stub', model: 'stub' } }), true)
      r.fire(f.session, e)
    }
    return e.seq
  }
  const log = () => fs.existsSync(logfile) ? fs.readFileSync(logfile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  async function finished(f, turn) {
    const deadline = Date.now() + 5000
    do {
      const record = log().find(r => r.event === 'finished' && r.sessionId === f.session.id && r.turn === turn)
      if (record) return record
      await delay(10)
    } while (Date.now() < deadline)
    assert.fail('chunked job did not finish')
  }
  return { inputs, outputs, runner, makeSession, event, user, end, log, finished }
}

test('a >6000-character owned window is covered in order, without sending a truncated surrogate or tool text', async (t) => {
  const { inputs, runner, makeSession, event, user, end, finished, log } = fixture(t)
  const parent = makeSession('parent')
  user(parent, 'INHERITED'); end(parent, undefined, 1)
  const f = makeSession('fork', parent.history, parent.history.length)
  const long = '起' + '文'.repeat(5995) + '😀' + '末'.repeat(51)
  user(f, long)
  user(f, 'PLUGIN-RECEIPT', 'plugin')
  event(f, 'assistant/message', { message: { content: [{ type: 'text', text: 'TOOL-PLAN' }, { type: 'tool-call' }] } })
  event(f, 'tool/result', { text: 'TOOL-RESULT' })
  end(f, undefined, 2)
  user(f, 'SECOND')
  const boundary = end(f, runner(), 3)
  user(f, 'NEWER-THAN-CUTOFF')
  const result = await finished(f, 3)
  assert.equal(result.outcome, 'no-new')
  assert.equal(result.checkedThrough, boundary)
  assert.ok(inputs.length >= 2)
  assert.ok(inputs.every(message => message.length <= 6000 && message.isWellFormed()))
  assert.equal(inputs.join('\n').replaceAll('用户：', '').replaceAll('\n', ''), long + 'SECOND')
  assert.equal(log().filter(r => r.event === 'chunk-checked').length, inputs.length - 1)
})

test('budgeted progress survives a new runner and retries only the failed suffix', async (t) => {
  const { inputs, outputs, runner, makeSession, user, end, finished, log } = fixture(t)
  const f = makeSession('session')
  user(f, 'a'.repeat(14)); user(f, 'b'.repeat(14)); user(f, 'c'.repeat(14))
  end(f, runner({ maxTranscriptChars: 18, maxChunksPerCheck: 1 }), 1)
  const first = await finished(f, 1)
  assert.equal(first.outcome, 'pending')
  assert.equal(first.chunksChecked, 1)
  assert.equal(first.checkedThrough, undefined)
  assert.equal(readSessionWrites(f.session.id)[0].outcome, 'pending')
  outputs.push(new Error('stub failure'))
  const resumed = makeSession(f.session.id, f.history)
  end(resumed, runner({ maxTranscriptChars: 18 }), 2)
  const second = await finished(resumed, 2)
  assert.equal(second.outcome, 'error')
  assert.equal(second.checkedThrough, undefined)
  assert.equal(log().filter(row => row.event === 'chunk-checked').length, 1)
  user(resumed, 'last')
  const boundary = end(resumed, runner({ maxTranscriptChars: 18 }), 3)
  const done = await finished(resumed, 3)
  assert.equal(done.checkedThrough, boundary)
  assert.equal(done.resumed, true)
  assert.deepEqual(inputs, ['用户：' + 'a'.repeat(14), '用户：' + 'b'.repeat(14), '用户：' + 'b'.repeat(14), '用户：' + 'c'.repeat(14), '用户：last'])
})

test('restart from the middle of one message is exact, and a changed resume event fails closed', async (t) => {
  const { inputs, runner, makeSession, user, end, finished, log } = fixture(t)
  const f = makeSession('offset')
  const text = '甲'.repeat(9) + '😀' + '乙'.repeat(22)
  user(f, text)
  const r = runner({ maxTranscriptChars: 13, maxChunksPerCheck: 1 })
  end(f, r, 1)
  assert.equal((await finished(f, 1)).outcome, 'pending')
  assert.equal(log().find(row => row.event === 'chunk-checked').next.offset, 9)
  const altered = makeSession(f.session.id, f.history)
  altered.history[0].data.message.content[0].text = text.replace('乙', '丙')
  end(altered, runner({ maxTranscriptChars: 13 }), 2)
  assert.equal((await finished(altered, 2)).reasonCode, 'checkpoint-unverified')
  assert.equal(inputs.length, 1)
  end(f, runner({ maxTranscriptChars: 13 }), 3)
  assert.equal((await finished(f, 3)).outcome, 'no-new')
  assert.equal(inputs.map(s => s.slice(3)).join(''), text)
})

test('dry run and impossible tiny budgets do not advance a cursor', async (t) => {
  const { inputs, runner, makeSession, user, end, finished, log } = fixture(t)
  const f = makeSession('dry')
  user(f, 'x'.repeat(25))
  end(f, runner({ maxTranscriptChars: 4 }), 1)
  assert.equal((await finished(f, 1)).reasonCode, 'chunk-size-too-small')
  assert.equal(inputs.length, 0)
  end(f, runner({ maxTranscriptChars: 12, dryRun: true, maxChunksPerCheck: 1 }), 2)
  const r = await finished(f, 2)
  assert.equal(r.outcome, 'dry-run')
  assert.equal(r.checkedThrough, undefined)
  assert.equal(log().filter(row => row.event === 'chunk-checked').length, 0)
})
