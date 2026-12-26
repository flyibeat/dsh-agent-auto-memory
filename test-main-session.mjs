import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createCheckpointDefinition, checkpointDecision, checkpointOptions, applyCheckpoint } from './checkpoint.mjs';
import { applyMemoryTool } from './memory-tool.mjs';
import { applyProjectMemoryTool } from './project-memory-tool.mjs';
import { isMainMemorySession } from './memory-scope.mjs';

const NS = 'agent-auto-memory-checkpoint';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'amem-regression-'));
process.env.DSH_HOME = path.join(tmp, 'dsh');
process.env.DSH_AGENTS_HOME = path.join(tmp, 'shared');
fs.mkdirSync(process.env.DSH_AGENTS_HOME, {recursive:true});
const project = path.join(tmp, 'project');
fs.mkdirSync(path.join(project, '.agents'), {recursive:true});
const sha = s => createHash('sha256').update(s).digest('hex');
function rig(config={}, header={id:'main'}, ownFrom=0) {
  const def=createCheckpointDefinition(config);
  let state=def.init(header,ownFrom); const events=[];
  function emit(type,data) { const e={seq:events.length,type,data};events.push(e);state=def.apply(state,e);def.stateSchema.parse(state);return e; }
  return {def,events,emit,get state(){return state},decision:()=>checkpointDecision(state,config),
    start(n,text='继续处理',kind='user'){emit('turn/start',{turn:n});emit('user/message',{id:'msg-'+events.length,role:'user',source:{kind},content:[{type:'text',text}]});},
    call(name='write',args={},id='c-'+events.length){emit('tool/call',{name,arguments:JSON.stringify(args),callId:id});return id;},
    result(id,isError=false){emit('tool/result',{message:{role:'tool',source:{kind:'tool',callId:id},toolCallId:id,isError,content:[{type:'text',text:'settled'}]}});},
    ptc(name='write',args={},isError=false){emit('tool/ptc-dispatch',{name,arguments:args,subCallId:'p-'+events.length,isError});},
    end(n,kind='completed'){emit('turn/end',{turn:n,reason:{kind}})},
    reply(text='本轮无新记忆',extra={}){emit('assistant/message',{message:{content:[{type:'text',text}]},...extra});}
  };
}
function firstTwo(r){for(let n=1;n<=2;n++){r.start(n);r.call();assert.equal(r.decision(),null);r.end(n);}}

test('default interval is three; invalid inputs are bounded',()=>{
 assert.equal(checkpointOptions().interval,3);for(const n of [0,-1,1.2,NaN,'3'])assert.equal(checkpointOptions({minUserTurns:n}).interval,3);assert.equal(checkpointOptions({minUserTurns:1000}).interval,100);
});
test('only third real user turn can trigger a routine reminder',()=>{const r=rig();firstTwo(r);r.start(3);assert.equal(r.decision(),'routine');});
test('read-only turns without signals never trigger a periodic check',()=>{const r=rig();for(let n=1;n<=9;n++){r.start(n);r.call('read');assert.equal(r.decision(),null);r.end(n);}});
test('multiple real messages in one turn count once',()=>{const r=rig();r.start(1);r.emit('user/message',{source:{kind:'user'},content:[{type:'text',text:'补充'}]});assert.equal(r.state.userTurns,1);});
test('plugin, automatic, child and missing-source messages do not count',()=>{for(const kind of ['goal','subagent','system',NS,undefined]){const r=rig();r.emit('turn/start',{turn:1});r.emit('user/message',{source:kind?{kind}:undefined,content:[{type:'text',text:'记住这个'}]});r.call();assert.equal(r.state.userTurns,0);assert.equal(r.decision(),null);}});
test('empty turn and duplicate start do not inflate count',()=>{const r=rig();r.emit('turn/start',{turn:1});assert.equal(r.state.userTurns,0);r.start(1);r.emit('turn/start',{turn:1});assert.equal(r.state.userTurns,1);});
test('remember and closing words bypass interval in strict mode',()=>{for(const text of ['请记住这条','别忘了用专用工具','好了','谢谢。','先到这里','remember this']){const r=rig();r.start(1,text);assert.equal(r.decision(),'explicit',text);}});
test('closing detection does not match inside unrelated words',()=>{const r=rig();r.start(1,'任务确定了吗');assert.equal(r.decision(),null);});
test('trigger-aware soft words wait for interval',()=>{const r=rig({mode:'trigger-aware'});r.start(1,'以后采用这个做法');assert.equal(r.decision(),null);r.end(1);r.start(2);r.end(2);r.start(3);assert.equal(r.decision(),'routine');});
test('manual remains hard-errors-only',()=>{const r=rig({mode:'manual'});r.start(1,'记住');r.call();assert.equal(r.decision(),null);const id=r.call('write_shared_memory',{path:'AGENTS.md'});r.result(id,true);assert.equal(r.decision(),'failed');});
test('settled native write success resets cycle, attempt does not',()=>{const r=rig();firstTwo(r);r.start(3);const id=r.call('write_shared_memory',{path:'AGENTS.md'});assert.equal(r.state.userTurns,3);assert.equal(r.decision(),null);r.result(id);assert.equal(r.state.userTurns,0);assert.equal(r.decision(),null);});
test('failed native write bypasses interval',()=>{const r=rig();r.start(1);const id=r.call('write_shared_memory',{path:'topics/a.md'});r.result(id,true);assert.equal(r.decision(),'failed');});
test('a success for another native target cannot hide failure',()=>{const r=rig();r.start(1);let id=r.call('write_shared_memory',{path:'topics/a.md'});r.result(id,true);id=r.call('write_shared_memory',{path:'topics/b.md'});r.result(id);assert.equal(r.decision(),'failed');id=r.call('write_shared_memory',{path:'topics/a.md'});r.result(id);assert.equal(r.decision(),null);assert.equal(r.state.userTurns,0);});
test('PTC success and failure use settled results',()=>{const r=rig();r.start(1);r.ptc('write_project_memory',{path:'AGENTS.md'},true);assert.equal(r.decision(),'failed');r.ptc('write_project_memory',{path:'AGENTS.md'});assert.equal(r.decision(),null);assert.equal(r.state.userTurns,0);});
test('suspicious command bypasses interval; read redirect does not',()=>{const r=rig();r.start(1);r.call('bash',{command:'echo bad > /work/.agents/topics/x.md'});assert.equal(r.decision(),'suspicious');const other=rig();other.start(1);other.call('bash',{command:'grep word /work/.agents/topics/x.md > /tmp/results.txt'});assert.equal(other.decision(),null);});
test('checking turn never recursively triggers and completion resets count',()=>{const r=rig();firstTwo(r);r.start(3);assert.equal(r.decision(),'routine');r.end(3);r.start(4,'记忆沉淀检查：',NS);r.call();assert.equal(r.state.userTurns,3);assert.equal(r.decision(),null);r.reply();r.end(4);assert.equal(r.state.userTurns,0);for(let n=5;n<7;n++){r.start(n);r.call();assert.equal(r.decision(),null);r.end(n);}r.start(7);assert.equal(r.decision(),'routine');});
test('interrupted check does not reset cycle',()=>{const r=rig();firstTwo(r);r.start(3,'检查',NS);r.reply('处理中',{interrupted:true});r.end(3,'aborted');assert.equal(r.state.userTurns,2);});
test('tool-bearing process reply is not a completed check',()=>{const r=rig();firstTwo(r);r.start(3,'检查',NS);r.emit('assistant/message',{message:{content:[{type:'text',text:'先查一下'},{type:'tool-call',name:'read'}]}});r.end(3);assert.equal(r.state.userTurns,2);});
test('no-new wording without a checkpoint does not fake completion',()=>{const r=rig();firstTwo(r);r.start(3);r.reply();assert.equal(r.decision(),'routine');r.end(3);assert.equal(r.state.userTurns,3);});
test('failed inline write cannot be hidden by no-new wording',()=>{const r=rig();firstTwo(r);r.start(3,'检查',NS);r.ptc('write_shared_memory',{path:'topics/a.md'},true);r.reply();r.end(3);assert.equal(r.state.userTurns,2);});
test('restored projection equals uninterrupted and cache suffix replay',()=>{const r=rig();firstTwo(r);const cut=r.events.length;const cached=structuredClone(r.state);r.start(3);r.ptc('write');let restored=r.def.init({id:'main'},0);for(const e of r.events)restored=r.def.apply(restored,e);assert.deepEqual(restored,r.state);let suffix=r.def.stateSchema.parse(cached);for(const e of r.events.slice(cut))suffix=r.def.apply(suffix,e);assert.deepEqual(suffix,r.state);assert.equal(checkpointDecision(restored),'routine');});
test('ordinary forks ignore inherited events but remain eligible',()=>{const original=rig();firstTwo(original);const fork=rig({}, {id:'fork',parentSession:'old',isSeeded:true},original.events.length);for(const e of original.events)fork.emit(e.type,e.data);assert.equal(fork.state.userTurns,0);fork.start(3);fork.call();assert.equal(fork.decision(),null);assert.equal(isMainMemorySession({id:'fork',header:{parentSession:'old'}}),true);});
test('subagent, forked child and restored child never count or prompt',()=>{for(const header of [{id:'child',origin:'subagent'},{id:'forked',origin:'subagent',parentSession:'main',isSeeded:true},{id:'nested',origin:'subagent',delegationDepth:4}]){const r=rig({},header);for(let n=1;n<=5;n++){r.start(n,'记住');r.ptc('write_shared_memory',{},true);assert.equal(r.decision(),null);r.end(n);}assert.equal(r.state.userTurns,0);}});
test('irrelevant events keep state identity; cache version tracks semantics',()=>{const r=rig();const previous=r.state;r.emit('unknown/event',{bad:'shape'});assert.equal(r.state,previous);assert.notEqual(r.def.stateVersion,createCheckpointDefinition({mode:'trigger-aware'}).stateVersion);});
test('hook registers, steers only once, and skips children before reading state',async()=>{const r=rig();firstTwo(r);r.start(3);const handlers={};let reads=0,calls=0;await applyCheckpoint({sessionProjections:{async register(){return {stateOf(){reads++;return r.state}}}},on(name,fn){handlers[name]=fn},logger:{}},{delivery:'inline',auditHistoryLimit:0});const session={id:'main',header:{}};const agent={session,async steer(m){assert.equal(m.role,'user');assert.equal(m.source.kind,NS);assert.ok(m.id);calls++;}};await handlers['agent/turn-stopping']({agent,turn:3});await handlers['agent/turn-stopping']({agent,turn:3});assert.equal(calls,1);await handlers['agent/turn-stopping']({agent:{session:{id:'child',header:{origin:'subagent'}}},turn:3});assert.equal(reads,1);});
test('disabled checkpoint never registers',async()=>{await applyCheckpoint({},{enabled:false});});

const tools=new Map();const ctx={tools:{register(t){tools.set(t.name,t);return ()=>tools.delete(t.name)}}};
applyMemoryTool(ctx);applyProjectMemoryTool(ctx,{projectRoot:project});
const main={agent:{session:{id:'main',header:{cwd:project}}}};
const child={agent:{session:{id:'child',header:{origin:'subagent',cwd:project}}}};
const pairArgs={topic:{path:'topics/pair.md',content:'topic',expectedRevision:'absent'},index:{path:'AGENTS.md',content:'index',expectedRevision:'absent'}};
for(const name of ['write_shared_memory','write_shared_memory_pair','write_project_memory'])test(name+' rejects child and missing context before any file changes',async()=>{const t=tools.get(name);for(const exec of [child,undefined,{agent:{session:{id:'missing-header'}}}])await assert.rejects(()=>t.execute(name.includes('pair')?pairArgs:{path:'AGENTS.md',content:'bad',expectedRevision:'absent'},exec),/MEMORY_(SUBAGENT_DENIED|SESSION_REQUIRED)/);assert.equal(fs.existsSync(path.join(process.env.DSH_AGENTS_HOME,'AGENTS.md')),false);assert.equal(fs.existsSync(path.join(project,'AGENTS.md')),false);});
test('main shared writer preserves create, CAS and previous backup',async()=>{const t=tools.get('write_shared_memory');const a=await t.execute({path:'topics/one.md',content:'first',expectedRevision:'absent'},main);assert.equal(a.revision,sha('first'));await assert.rejects(()=>t.execute({path:'topics/one.md',content:'wrong',expectedRevision:'absent'},main));const b=await t.execute({path:'topics/one.md',content:'second',expectedRevision:a.revision},main);assert.equal(fs.readFileSync(b.backup,'utf8'),'first');assert.equal(fs.readFileSync(path.join(process.env.DSH_AGENTS_HOME,'topics/one.md'),'utf8'),'second');});
test('main pair writer still commits topic and index together',async()=>{const r=await tools.get('write_shared_memory_pair').execute(pairArgs,main);assert.equal(r.topic.revision,sha('topic'));assert.equal(r.index.revision,sha('index'));});
test('main project writer works from the verified session',async()=>{const r=await tools.get('write_project_memory').execute({path:'AGENTS.md',content:'project',expectedRevision:'absent'},main);assert.equal(r.revision,sha('project'));});
test('ordinary fork is allowed, fixed root does not bypass child guard',async()=>{const t=tools.get('write_project_memory');await assert.rejects(()=>t.execute({path:'AGENTS.md',content:'child',expectedRevision:sha('project')},child),/MEMORY_SUBAGENT_DENIED/);const fork={agent:{session:{id:'fork',header:{parentSession:'old',isSeeded:true,cwd:project}}}};await t.execute({path:'.agents/topics/fork.md',content:'ok',expectedRevision:'absent'},fork);});
test('writers still reject traversal and failed pair leaves no orphan',async()=>{await assert.rejects(()=>tools.get('write_shared_memory').execute({path:'../escape.md',content:'no',expectedRevision:'absent'},main));await assert.rejects(()=>tools.get('write_shared_memory_pair').execute({topic:{path:'topics/orphan.md',content:'no',expectedRevision:'absent'},index:{path:'AGENTS.md',content:'bad',expectedRevision:'absent'}},main));assert.equal(fs.existsSync(path.join(process.env.DSH_AGENTS_HOME,'topics/orphan.md')),false);});
