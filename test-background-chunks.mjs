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
  const requests = []
  const inputs = []
  const outputs = []
  function runner(config = {}) {
    let fire
    const r = createBackgroundRunner({
      on(event, listener) { if (event === 'session/event') fire = listener },
      logger: { warn() {} },
      llm: { async *stream(req) {
        requests.push(req)
        const payload = req.messages[0].content[0].text
        const marker = '\n\n会话材料：\n'
        assert.ok(payload.indexOf('现有主题索引：') >= 0 && payload.indexOf(marker) > payload.indexOf('现有主题索引：'))
        const text = payload.slice(payload.indexOf(marker) + marker.length)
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
  return { requests, inputs, outputs, runner, makeSession, event, user, end, log, finished }
}

test('memory request identity follows only the owning session, not the check, chunk, or runner', async t => {
  const { requests, runner, makeSession, user, end, finished, log } = fixture(t)
  const a = makeSession('主会话/A:1'), b = makeSession('主会话/B:2')
  user(a, 'A'.repeat(38))
  end(a, runner({ maxTranscriptChars: 18 }), 1); await finished(a, 1)
  assert.ok(requests.length > 1)
  const first = requests[0]
  assert.match(first.sessionId, /^mem-[0-9a-f]{32}$/)
  assert.notEqual(first.sessionId, a.session.id)
  assert.equal(first.purpose, 'memory-checkpoint')
  const resumed = makeSession(a.session.id, a.history)
  user(resumed, 'new content')
  end(resumed, runner(), 2); await finished(resumed, 2)
  assert.ok(requests.every(r => r.sessionId === first.sessionId))
  assert.ok(requests.every(r => r.system === first.system))
  for (const r of requests) {
    for (const key of ['headers', 'prompt_cache_key', 'promptCacheKey', 'cacheRetention', 'conversationId']) assert.ok(!(key in r))
    assert.equal(r.messages.length, 1)
    assert.ok(!JSON.stringify([r.system, r.messages]).includes(first.sessionId))
  }
  assert.ok(log().some(r => r.event === 'finished' && r.sessionId === a.session.id))
  assert.ok(!JSON.stringify(log()).includes(first.sessionId))
  assert.ok(!requests.at(-1).messages[0].content[0].text.includes('AAAAAAAAAA'))
  user(b, 'other')
  end(b, runner(), 1); await finished(b, 1)
  assert.notEqual(requests.at(-1).sessionId, first.sessionId)
  const prefix = req => req.messages[0].content[0].text.split('\n\n会话材料：\n')[0]
  assert.equal(prefix(requests.at(-1)), prefix(requests.at(-2)))
  assert.match(prefix(requests.at(-1)), /输出 JSON.*至多 4 项[\s\S]*现有主题索引/)
  user(b, 'legacy gateway')
  end(b, runner({ stableSessionId: false }), 2); await finished(b, 2)
  assert.ok(!('sessionId' in requests.at(-1)))
})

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

test('changes to preview and chunk limits apply only to the next scheduled job', async t => {
  const { runner, makeSession, user, end, finished } = fixture(t)
  let preview = true, chars = 100
  const r = runner({ dryRun: { get: () => preview }, maxTranscriptChars: { get: () => chars } })
  const f = makeSession('changed-after-schedule')
  user(f, 'first')
  end(f, r, 1)
  preview = false; chars = 4
  assert.equal((await finished(f, 1)).outcome, 'dry-run')
  user(f, 'second'); end(f, r, 2)
  assert.equal((await finished(f, 2)).reasonCode, 'chunk-size-too-small')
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

test('two successes and one blocked plan: restart drains only the outstanding item without re-extracting',async t=>{
  const {inputs,outputs,runner,makeSession,user,end,finished,log}=fixture(t)
  const f=makeSession('partial')
  const home=process.env.DSH_AGENTS_HOME, project=f.session.header.cwd
  fs.mkdirSync(path.join(project,'.agents','topics'),{recursive:true})
  fs.writeFileSync(path.join(home,'AGENTS.md'),'> mem-budget root-kb=1 longdoc-kb=50 longdoc-entries=40\n')
  const root=path.join(project,'AGENTS.md')
  fs.writeFileSync(root,'# Project\n## 固定\n'+'x'.repeat(1100))
  const plan=(topic,scope='personal')=>({topic:topic+'.md',title:topic,scope,body:'secret-candidate-'+topic,tags:topic})
  outputs.push({entries:[plan('alpha'),plan('beta','project'),plan('gamma')]})
  user(f,'first-private-transcript'); const boundary=end(f,runner({autoMaintain:true}),1)
  const first=await finished(f,1)
  assert.equal(first.outcome,'partial');assert.equal(first.writtenEntries,2);assert.equal(first.pendingCount,1)
  assert.equal(first.extractedThrough,boundary);assert.equal(first.checkedThrough,undefined)
  const wire=readSessionWrites('partial').find(r=>r.outcome==='partial')
  assert.equal(wire.failures[0].topic,'beta.md');assert.equal(wire.failures[0].code,'no-safe-root-blocks')
  assert.doesNotMatch(JSON.stringify(log()),/secret-candidate|private-transcript/)
  const queueDir=path.join(process.env.DSH_HOME,'memory-pending')
  const state=()=>JSON.parse(fs.readFileSync(path.join(queueDir,fs.readdirSync(queueDir)[0]),'utf8'))
  assert.deepEqual(state().pending.map(i=>i.plan.topic),['beta.md'])
  assert.doesNotMatch(JSON.stringify(state()),/first-private-transcript|secret-candidate-alpha/)
  const old=fs.statSync(path.join(home,'topics','alpha.md')).mtimeMs
  fs.writeFileSync(root,'# Project\n')
  const reload=makeSession('partial',f.history)
  end(reload,runner({autoMaintain:true}),2)
  const recovered=await finished(reload,2)
  assert.equal(recovered.recovered,1);assert.equal(recovered.outcome,'written')
  assert.match(fs.readFileSync(path.join(project,'.agents','topics','beta.md'),'utf8'),/secret-candidate-beta/)
  assert.equal(old,fs.statSync(path.join(home,'topics','alpha.md')).mtimeMs)
  assert.equal(state().pending.length,0);assert.equal(inputs.length,1)
  user(reload,'fresh');end(reload,runner({autoMaintain:true}),3);await finished(reload,3)
  assert.deepEqual(inputs,['用户：first-private-transcript','用户：fresh'])
})

test('damaged extraction queue blocks the model and preserves the failure state',async t=>{
  const {inputs,runner,makeSession,user,end,finished}=fixture(t)
  const f=makeSession('damaged')
  user(f,'first');end(f,runner(),1);await finished(f,1)
  const dir=path.join(process.env.DSH_HOME,'memory-pending')
  const file=path.join(dir,fs.readdirSync(dir)[0]);fs.writeFileSync(file,'not JSON')
  user(f,'next');end(f,runner(),2)
  const result=await finished(f,2)
  assert.deepEqual(result.errors,['queue-unavailable']);assert.equal(inputs.length,1)
  assert.equal(fs.readFileSync(file,'utf8'),'not JSON')
})
