import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseIndexRows } from './compose.mjs'
import { maintainMemoryScope, manageTopic, queryTopics, rollbackIndex, writeBudgetedEntry, migrateIndex } from './memory-maintenance.mjs'
import { writeSharedMemory } from './memory-store.mjs'
import { writeProjectMemory } from './project-memory-store.mjs'
import { createReadTracker } from './topic-access.mjs'
import { supportDirectory } from './atomic-memory-store.mjs'

const now = Date.UTC(2026,0,1), day = 86400000
const budget = '> mem-budget root-kb=2 longdoc-kb=50 longdoc-entries=40'
const row = (n,kw=n)=>'| '+n+' | `topics/'+n+'.md` | '+kw+' |'
const root = lines=>['# Root',budget,'## 主题索引','','| 主题 | 文件 | 关键词 |','|---|---|---|',...lines,'','## 固定规则','原样保留。',''].join('\r\n')
async function fixture(t,initial) {
  const dir = await mkdtemp(join(tmpdir(),'catalog-'))
  const sharedRoot=join(dir,'shared'), project=join(dir,'project'), protectedRoot=join(dir,'host')
  for (const path of [join(sharedRoot,'topics'),join(project,'.agents','topics'),protectedRoot]) await mkdir(path,{recursive:true})
  const file=join(sharedRoot,'AGENTS.md')
  await writeFile(file,initial)
  t.after(async()=>{for(const path of [dir,supportDirectory(sharedRoot),supportDirectory(project)]) await rm(path,{recursive:true,force:true})})
  return { opts:{root:sharedRoot,sharedRoot,protectedRoot,scope:'personal',scan:false,hotLimit:2,now},project,dir,
    body:()=>readFile(file,'utf8'), page:(i=0)=>join(sharedRoot,'.amem-index','page-'+i+'.json') }
}

test('mixed lists, bare table paths and duplicate aliases migrate once; fenced examples and prose survive',async t=>{
  const legacy=root([row('甲','甲、二、三、四、五、六、七、八'), '| 乙 | topics/乙.md | 更正 |',
    '- **早期别名** → `~/.agents/topics/甲.md`（代称,备用）','- **丙** → `topics/丙.md`',
    '保留说明','~~~md',row('不可登记'),'~~~'])
  const {opts,body,page}=await fixture(t,legacy)
  const pass=await maintainMemoryScope(opts)
  assert.equal(pass.results[0].outcome,'optimized')
  const after=await body()
  assert.ok(after.includes('保留说明\r\n~~~md\r\n'+row('不可登记')))
  assert.ok(after.endsWith('## 固定规则\r\n原样保留。\r\n'))
  assert.doesNotMatch(after,/\| 主题 \|/); assert.doesNotMatch(after,/(?<!\r)\n/)
  assert.equal(parseIndexRows(after).length,2)
  assert.ok(parseIndexRows(after).every(r=>r.items.length<=6))
  assert.equal(await readFile(join(opts.root,'.amem-index','original.md'),'utf8'),legacy)
  assert.equal(JSON.parse(await readFile(page(),'utf8')).rows.length,3)
  assert.equal((await queryTopics(opts,{query:'早期别名'}))[0].topic,'甲.md')
  assert.equal((await queryTopics(opts,{query:'备用'}))[0].topic,'甲.md')
  assert.equal((await queryTopics(opts,{query:'丙'}))[0].tier,'cold')
  assert.deepEqual((await maintainMemoryScope(opts)).results,[])
  assert.equal(await body(),after)
  assert.equal((await rollbackIndex(opts)).applied,false)
  assert.equal((await rollbackIndex(opts,true)).entries,3)
  assert.match(await body(),/\| 主题 \|/); assert.equal(parseIndexRows(await body()).length,3)
  await maintainMemoryScope(opts); assert.equal((await queryTopics(opts)).length,3)
})

test('project and personal remain distinct; old project links are not registered twice',async t=>{
  const {opts,project}=await fixture(t,root([row('甲')]))
  const p={...opts,scope:'project',root:project}
  const path='.agents/topics/甲.md'
  await writeFile(join(project,'AGENTS.md'),'# P\n## 主题索引\n- **主机** → `'+path+'`（库名）\n- **引用** → `~/.agents/topics/甲.md`（跨项目）\n')
  await writeFile(join(project,path),'# 甲\n库名')
  await maintainMemoryScope(p)
  const result=await queryTopics(p,{query:'库名'})
  assert.deepEqual(result.map(r=>r.path),[path]); assert.equal((await queryTopics(p,{query:'跨项目'})).length,0)
  const oldRoot=await readFile(join(project,'AGENTS.md'),'utf8')
  await writeBudgetedEntry({...p,autoMaintain:true,when:'2026-01-01',plan:{scope:'project',topic:'甲.md',title:'局部约定',body:'检索流程'}})
  assert.equal(parseIndexRows(await readFile(join(project,'AGENTS.md'),'utf8')).filter(r=>r.path===path).length,1)
  assert.ok(oldRoot.includes('~/.agents/topics/甲.md'))
  assert.equal((await queryTopics(opts))[0].path,'topics/甲.md')
})

test('frequency decays; only old, previously used, non-pinned cold entries are isolated, restore preserves body',async t=>{
  const {opts,body}=await fixture(t,root(['A','B','C','D'].map(n=>row(n))))
  const path='topics/B.md', file=join(opts.root,path)
  await writeFile(file,'# B\nOriginal body')
  await maintainMemoryScope(opts)
  await manageTopic(opts,path,'use'); await manageTopic(opts,path,'use')
  await manageTopic(opts,'topics/A.md','pin')
  assert.ok(parseIndexRows(await body()).some(r=>r.path===path))
  const later={...opts,now:now+181*day}
  await manageTopic(later,'topics/C.md','use')
  await maintainMemoryScope(later)
  assert.deepEqual((await queryTopics(later,{isolated:true})).map(x=>x.path),[path])
  assert.deepEqual((await queryTopics(later)).map(x=>x.topic).sort(),['A.md','C.md','D.md'])
  await assert.rejects(rollbackIndex(later,true),/restore-isolated-first/)
  await assert.rejects(writeBudgetedEntry({...later,plan:{topic:'B.md',scope:'personal',title:'hidden',body:'skip'}}),/topic-isolated/)
  await manageTopic(later,path,'restore')
  assert.equal((await queryTopics(later,{query:'B'}))[0].tier,'hot')
  assert.equal(await readFile(file,'utf8'),'# B\nOriginal body')
})

test('pages retain all cold entries across restarts and missing catalog fails closed',async t=>{
  const legacy=root(Array.from({length:2600},(_,i)=>row('record-'+i,'term-'+i+'、'+'word'.repeat(31))))
  const {opts,body,page}=await fixture(t,legacy)
  await maintainMemoryScope(opts)
  assert.ok(Buffer.byteLength(await body())<=2048)
  assert.equal((await queryTopics({...opts},{query:'record-2599.md'}))[0].tier,'cold')
  await access(page(1))
  const prior=await body()
  await writeFile(page(1),'not json')
  assert.equal((await maintainMemoryScope(opts)).results[0].reasonCode,'catalog-unavailable')
  assert.equal(await body(),prior)
  for(const [write,where,prefix] of [[writeSharedMemory,opts.root,''],[writeProjectMemory,opts.root,'.agents/']]) {
    await assert.rejects(write(where,{path:prefix+'.amem-index/page-0.json',expectedRevision:'absent',content:'{}'}),/path must/)
  }
})

test('successful access signals ignore subagents, failed reads, repeated reads and other directories',()=>{
  const track=createReadTracker(),scope={root:tmpdir(),scope:'personal'},s={id:'s',header:{cwd:tmpdir()}}
  const event=(name,isError=false)=>({type:'tool/ptc-dispatch',data:{name:'ops_inspect_local_file',arguments:{path:name},isError}})
  const child={...s,header:{...s.header,origin:'subagent'}}
  track.observe(child,event('topics/X.md')); assert.equal(track.has(child),false)
  track.observe(s,event('topics/A.md',true));track.observe(s,event('other/topics/Z.md'))
  track.observe(s,event('topics/B.md'));track.observe(s,event('topics/B.md'))
  assert.deepEqual(track.take(s,{shared:scope})[0].used,['topics/B.md'])
})

test('only opted-in historical sections can move; protected prose remains intact',async t=>{
  const text=budget+'\n## 固定规则 [可下沉]\n常驻约束\n## 普通资料 [可下沉]\n'+'保留'.repeat(360)+'\n'
  const {opts,body}=await fixture(t,text)
  const pass=await maintainMemoryScope(opts)
  assert.equal(pass.results[0]?.outcome,'optimized',JSON.stringify(pass.results.map(r=>r.reasonCode)))
  const after=await body()
  assert.match(after,/^## 固定规则 \[可下沉\]\n常驻约束/m)
  assert.doesNotMatch(after,/^## 普通资料 \[可下沉\]/m)
  assert.ok(!after.includes('保留'.repeat(360)) && Buffer.byteLength(after)<=2048)
  const archived=(await queryTopics(opts)).find(r=>r.topic.includes('续卷'))
  assert.ok((await readFile(join(opts.root,archived.path),'utf8')).includes('保留'.repeat(360)))
})

test('registered tools keep custom hot limits, paginate, and cannot act for child sessions',async t=>{
  const {opts,body,project}=await fixture(t,root(Array.from({length:17},(_,i)=>row('k'+i))))
  const previous = [process.env.DSH_HOME,process.env.DSH_AGENTS_HOME]
  process.env.DSH_HOME=opts.protectedRoot; process.env.DSH_AGENTS_HOME=opts.sharedRoot
  t.after(()=>['DSH_HOME','DSH_AGENTS_HOME'].forEach((k,i)=>{if(previous[i]==null) delete process.env[k];else process.env[k]=previous[i]}))
  await maintainMemoryScope(opts)
  const {applyMemoryTool}=await import('./memory-tool.mjs')
  const tools=new Map(), main={agent:{session:{id:'lookup',header:{cwd:project}}}}
  const child={agent:{session:{id:'child',header:{cwd:project,origin:'subagent'}}}}
  applyMemoryTool({tools:{register(tool){tools.set(tool.name,tool);return ()=>{}}}})
  const search=tools.get('search_memory_topics'), manage=tools.get('manage_memory_topic')
  const query={scope:'personal',query:''}
  const first=await search.execute(query,main)
  assert.equal(first.nextOffset,12)
  const last=await search.execute({...query,offset:first.nextOffset},main)
  assert.equal(last.rows.length,5)
  assert.ok(!('nextOffset' in last))
  const chosen=await search.execute({...query,query:'topics/k16.md'},main)
  assert.equal(chosen.heatRecorded,true)
  assert.equal(parseIndexRows(await body()).length,2)
  assert.ok(parseIndexRows(await body()).some(x=>x.path==='topics/k16.md'))
  await assert.rejects(search.execute(query,child),/SUBAGENT_DENIED/)
  await assert.rejects(manage.execute({scope:'personal',action:'pin',path:'topics/k16.md'},child),/SUBAGENT_DENIED/)
  await assert.rejects(manage.execute({scope:'personal',action:'restore',path:'../other.md'},main),/unknown-topic/)
})

test('a guarded downgrade cannot publish an incomplete table when v1 cannot fit',async t=>{
  const {opts,body}=await fixture(t,root(Array.from({length:110},(_,i)=>row('legacy-'+i))))
  await maintainMemoryScope(opts)
  const before=await body()
  const report=await rollbackIndex(opts)
  assert.ok(report.bytes>report.limit)
  await assert.rejects(rollbackIndex(opts,true),/root-index-over-budget/)
  assert.equal(await body(),before)
})

test('explicit migration checks the exact root version and never moves a body or activates aging',async t=>{
  const {contentRevision}=await import('./atomic-memory-store.mjs')
  const original=root([row('alpha'),row('beta')])
  const {opts,body,page}=await fixture(t,original)
  const revision=contentRevision(original)
  assert.equal((await migrateIndex(opts,revision)).applied,false)
  await assert.rejects(access(page()),{code:'ENOENT'})
  await assert.rejects(migrateIndex(opts,'0'.repeat(64),true),/revision-conflict/)
  assert.equal(await body(),original)
  const result=await migrateIndex(opts,revision,true)
  assert.equal(result.entries,2);assert.ok(result.applied)
  assert.equal((await migrateIndex(opts,contentRevision(await body()),true)).changed,0)
  const over=budget+'\n## 太长 [可下沉]\n'+'x'.repeat(2200)
  await writeFile(join(opts.root,'AGENTS.md'),over)
  await assert.rejects(migrateIndex(opts,contentRevision(over),true),/root-index-over-budget/)
  assert.equal(await body(),over)
})

test('topic tools stay within the host JSON schema subset at registration',async()=>{
  const {applyMemoryTool}=await import('./memory-tool.mjs')
  const accepted = new Set(['type','properties','required','additionalProperties','items','enum','const','oneOf','description','title'])
  function check(schema) {
    for(const key of Object.keys(schema)) assert.ok(accepted.has(key),'unsupported schema keyword: '+key)
    for(const sub of Object.values(schema.properties || {})) check(sub)
    for(const sub of schema.oneOf || []) check(sub)
    if(schema.items) check(schema.items)
  }
  const names=[]
  applyMemoryTool({tools:{register(def){check(def.parameters);check(def.output.schema);names.push(def.name);return ()=>{}}}})
  assert.deepEqual(names.sort(),['manage_memory_topic','search_memory_topics','write_shared_memory','write_shared_memory_pair'])
})
