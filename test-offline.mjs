/** Offline supplementary coverage of command detection and hook lifecycle. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, name, inject, Config } from './checkpoint-entry.js';
import { applyBackground, backgroundRunner } from './background.mjs';
import { readSessionWrites } from './writes-route.mjs';
import { createCheckpointDefinition, checkpointDecision } from './checkpoint.mjs';

function harness(config={}) {
 const def=createCheckpointDefinition(config), session={id:'main',header:{id:'main'}};
 let state=def.init(session.header,0),seq=0;
 const handlers=new Map(), steers=[], warnings=[];
 const ctx={logger:{info(){},warn(e){warnings.push(e)}},sessionProjections:{async register(){return {stateOf(){return state}}}},on(n,fn){handlers.set(n,fn)}};
 function emit(type,data){state=def.apply(state,{seq:seq++,type,data});def.stateSchema.parse(state);}
 function start(turn,text='继续处理'){emit('turn/start',{turn});emit('user/message',{source:{kind:'user'},content:[{type:'text',text}]});}
 function call(tool,args){emit('tool/call',{callId:'c-'+seq,name:tool,arguments:JSON.stringify(args)});}
 const agent={session,async steer(message){steers.push(message)}};
 return {ctx,session,agent,emit,start,call,handlers,steers,warnings,get state(){return state},decision(){return checkpointDecision(state,config)},async stop(turn){return handlers.get('agent/turn-stopping')?.({agent,turn})}};
}
const home=fs.mkdtempSync(path.join(os.tmpdir(),'amem-offline-'));
process.env.DSH_HOME=home;
test('entry exports the required projection injection',()=>{assert.equal(name,'agent-auto-memory-checkpoint');assert.deepEqual(inject,['sessionProjections']);});
const writes=[
 ['ops_bash','python x.py >> ~/.agents/topics/a.md'],
 ['bash','echo hi > ~/.agents/topics/通用经验.md'],
 ['ops_bash','python -c "open(\'/home/u/.agents/AGENTS.md\',\'w\').write(\'x\')"'],
 ['pwsh','Set-Content -Path ~/.agents/topics/a.md -Value x'],
 ['ops_bash','cp a.md ~/.agents/topics/b.md'],
 ['ops_bash','grep -n foo src.md >> ~/.agents/AGENTS.md'],
 ['ops_bash','rm ~/.agents/topics/a.md'],
];
for(const [tool,command] of writes)test('detect command write target: '+command,()=>{const h=harness();h.start(1);h.call(tool,{command});assert.equal(h.decision(),'suspicious');});
const reads=[
 'grep -n "foo" ~/.agents/topics/a.md','cat ~/.agents/AGENTS.md | head -20','ls -la ~/.agents/topics/','stat ~/.agents/topics/a.md',
 'echo probe > /dev/null; echo "只在注释里提到 ~/.agents/topics/probe.md"','grep -n foo ~/.agents/topics/a.md > /tmp/o.txt',
 'cat ~/.agents/AGENTS.md | tee /tmp/copy.txt','cp ~/.agents/topics/a.md D:/work/backup.md',
];
for(const command of reads)test('do not misclassify read/nonmemory destination: '+command,()=>{const h=harness({minUserTurns:1});h.start(1);h.call('ops_bash',{command});assert.equal(h.decision(),'routine');});
test('custom mutating names and built-in command tools are observed',()=>{for(const tool of ['bash','edit','ops_bash','apply_patch','pwsh','mcp__fs__write_file']){const h=harness({minUserTurns:1});h.start(1);h.call(tool,{command:'echo hi',file_path:'x'});assert.equal(h.decision(),'routine',tool);}});
test('custom triggerWords replaces soft signal vocabulary',()=>{const h=harness({mode:'trigger-aware',triggerWords:['永久偏好'],minUserTurns:1});h.start(1,'以后再说');assert.equal(h.decision(),null);h.start(2,'这是永久偏好');assert.equal(h.decision(),'routine');});
test('detectSuspicious false preserves interval-controlled checks',()=>{const h=harness({detectSuspicious:false,minUserTurns:1});h.start(1);h.call('ops_bash',{command:'echo x > ~/.agents/topics/a.md'});assert.equal(h.decision(),'routine');});
test('PTC write dispatch is detected without a top-level hook',()=>{const h=harness();h.start(1);h.emit('tool/ptc-dispatch',{subCallId:'nested',name:'ops_bash',arguments:{command:'echo x > ~/.agents/topics/a.md'},isError:false});assert.equal(h.decision(),'suspicious');});
test('steer failures warn without breaking the turn; no pre-execute interception',async()=>{const h=harness({minUserTurns:1});await apply(h.ctx,{delivery:'inline',minUserTurns:1});h.start(1);h.call('write',{});h.agent.steer=async()=>{throw Error('expected test failure')};await assert.doesNotReject(()=>h.stop(1));assert.equal(h.warnings.length,1);assert.equal(h.handlers.has('tools/pre-execute'),false);});
test('custom reason and valid UserMessage are preserved',async()=>{const h=harness({minUserTurns:1});await apply(h.ctx,{delivery:'inline',minUserTurns:1,reason:'custom memory reminder'});h.start(1);h.call('write',{});await h.stop(1);const m=h.steers[0];assert.equal(m.content[0].text,'custom memory reminder');assert.equal(m.role,'user');assert.equal(m.source.kind,'agent-auto-memory-checkpoint');assert.ok(m.id);});
test('audit history is bounded, local-date stamped, and not a trigger gate',async()=>{const h=harness({minUserTurns:1});await apply(h.ctx,{delivery:'inline',minUserTurns:1,auditHistoryLimit:2,maxRemembered:2});for(let turn=1;turn<=3;turn++){h.start(turn);h.call('write',{});await h.stop(turn);}const last=JSON.parse(fs.readFileSync(path.join(home,'logs','agent-auto-memory-checkpoint-last.json'),'utf8'));const history=JSON.parse(fs.readFileSync(path.join(home,'logs','agent-auto-memory-checkpoint-history.json'),'utf8'));const d=new Date(),pad=n=>String(n).padStart(2,'0');assert.equal(last.date,d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()));assert.equal(last.kind,'routine');assert.equal(last.mode,'strict');assert.equal(history.length,2);assert.equal(h.steers.length,3);await h.stop(1);assert.equal(h.steers.length,3,'stale turn events must not prompt');await h.stop(3);assert.equal(h.steers.length,3);h.handlers.get('session/disposed')(h.session);});

test('host defaults to silent background and preserves explicit preferences', () => {
  const defaults = Config({});
  assert.equal(defaults.delivery.get(), 'background');
  assert.equal(defaults.receipt.get(), false);
  const selected = Config({ delivery: 'inline', receipt: true });
  assert.equal(selected.delivery.get(), 'inline');
  assert.equal(selected.receipt.get(), true);
  assert.throws(() => Config({ delivery: 'typo' }));
});

test('an unavailable backend skips, never sends a prompt, and records the reason', async () => {
  const h = harness();
  await apply(h.ctx, {});
  h.start(1, '请记住我刚才的设置');
  await h.stop(1);
  assert.deepEqual(h.steers, []);
  assert.deepEqual(h.warnings, []);
  assert.equal(readSessionWrites('main')[0].reasonCode, 'background-unavailable');
});

test('selecting the execution mode takes effect without restarting or changing the interval', async () => {
  const h = harness();
  const cleanups = [];
  const ctx = { on() {}, effect(effect) { cleanups.push(effect()); } };
  applyBackground(ctx);
  const runner = applyBackground(ctx);
  cleanups[0]();
  assert.equal(backgroundRunner(), runner, 'disposing a stale instance keeps the replacement');
  const scheduled = [];
  const schedule = runner.schedule;
  runner.schedule = job => { scheduled.push(job); return schedule(job); };
  let mode = 'background', notify = false;
  const config = { delivery: { get: () => mode }, receipt: { get: () => notify }, auditHistoryLimit: 0 };
  await apply(h.ctx, config);
  const trigger = async n => { h.start(n, '请记住这条规则'); await h.stop(n); };
  await trigger(1); await h.stop(1);
  assert.equal(scheduled.length, 1); assert.equal(h.steers.length, 0);
  assert.equal(scheduled[0].notify(), false);
  mode = 'inline'; await trigger(2);
  assert.equal(h.steers.length, 1); assert.equal(scheduled.length, 1);
  mode = 'background'; notify = true; await trigger(3);
  assert.equal(scheduled.length, 2); assert.equal(scheduled[1].notify(), true);
  notify = false; assert.equal(scheduled[1].notify(), false);
  cleanups[1](); await trigger(4);
  assert.equal(h.steers.length, 1); assert.equal(backgroundRunner(), null);
  assert.deepEqual(h.warnings, []);
});
