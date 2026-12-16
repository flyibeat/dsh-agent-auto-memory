/** Durable extraction cursor + outstanding plans. No transcript or credentials in the queue. */
import { createHash, randomUUID } from 'node:crypto'
import { join, resolve } from 'node:path'
import { open, rename, unlink, readFile, mkdir } from 'node:fs/promises'
import { assertPhysicalDirectory, regularOrAbsent } from './atomic-memory-store.mjs'

const key = text => createHash('sha256').update(text).digest('hex')
const known = new Set(['no-safe-root-blocks','project-root-not-found','root-index-over-budget','topic-over-budget',
  'catalog-unavailable','catalog-row-too-large','protected-root','scope-overlap','ambiguous-index','ambiguous-topic',
  'archive-is-read-only','archive-name-conflict','topic-directory-over-budget','entry-too-large','too-many-volumes',
  'queue-unavailable','target-changed','topic-isolated','invalid-budget','no-index-keywords','no-model-selection',
  'revision-conflict','timeout','cancelled','invalid-output','rate-limit','unavailable','write-failed','permission-denied',
  'storage-full','unsafe-target','chunk-progress-failed','maintenance-io'])
export function reasonFor(error) {
  const raw = String(error?.reason || error?.message || error)
  if (known.has(raw)) return raw
  if (raw.includes('超预算')) return 'topic-over-budget'
  if (raw.includes('revision conflict')) return 'revision-conflict'
  if (raw.includes('physical directory') || raw.includes('not a link') || raw.includes('path must')) return 'unsafe-target'
  if (['EPERM','EACCES'].includes(error?.code)) return 'permission-denied'
  if (error?.code === 'ENOSPC') return 'storage-full'
  return 'write-failed'
}

export const queueFile = (home,id) => join(home,'memory-pending',key(id)+'.json')
const binding = (job,scopes,plan) => key(JSON.stringify([resolve(job.cwd || job.session.header.cwd || '.'),
  plan.scope === 'project' ? scopes.project?.root || null : scopes.shared.root]))

export async function openQueue(home, job, scopes, validate) {
  const file = queueFile(home,job.session.id)
  const dir = join(home,'memory-pending')
  const state = {version:1, session:key(job.session.id), pending:[]}
  const check = async () => {
    await assertPhysicalDirectory(home,'host')
    await assertPhysicalDirectory(dir,'memory-pending')
    return regularOrAbsent(file)
  }
  try {
    if (await check()) {
      const data = JSON.parse(await readFile(file,'utf8'))
      if (data?.version !== 1 || data.session !== state.session || !Array.isArray(data.pending) ||
          !Number.isSafeInteger(data.cursor?.turn) || (!Number.isSafeInteger(data.cursor.through) && !data.cursor.chunk?.next)) throw Error()
      for (const item of data.pending) {
        item.plan = validate(item.plan)
        if (item.id !== key(JSON.stringify(item.plan)) || !/^[a-f0-9]{64}$/.test(item.target) ||
            !/^\d{4}-\d{2}-\d{2}$/.test(item.when) || !Number.isSafeInteger(item.attempts) || item.attempts < 0) throw Error()
      }
      state.pending = data.pending; state.cursor = data.cursor
    }
  } catch (e) { if (e.code !== 'ENOENT') throw new Error('queue-unavailable') }

  async function persist() {
    const tmp = file+'.'+randomUUID()+'.tmp'
    let created = false
    try {
      await mkdir(home,{recursive:true})
      await assertPhysicalDirectory(home,'host')
      try { await mkdir(dir,{mode:0o700}) } catch(e) { if(e.code !== 'EEXIST') throw e }
      await check()
      const handle = await open(tmp,'wx',0o600); created = true
      try { await handle.writeFile(JSON.stringify(state),'utf8'); await handle.sync() } finally { await handle.close() }
      // Never unlink the last durable cursor when the OS refuses replacement.
      await rename(tmp,file); created = false
    } catch { throw new Error('queue-unavailable') }
    finally { if (created) await unlink(tmp).catch(()=>{}) }
  }

  async function stage(plans, next, through) {
    const added = []
    for (const plan of plans) {
      const id = key(JSON.stringify(plan))
      if (state.pending.some(x=>x.id === id)) continue
      const item = {id, plan, target:binding(job,scopes,plan), when:job.when, attempts:0}
      // No ancestor was authorized yet: only the original workspace itself may become the target.
      if (plan.scope === 'project' && !scopes.project && job.cwd) item.awaiting = key(resolve(job.cwd))
      added.push(item); state.pending.push(item)
    }
    state.cursor = next ? {turn:job.turn, chunk:{turn:job.turn,windowThrough:through,next}} : {turn:job.turn,through}
    await persist()
    return added
  }

  async function drain(entries, apply, report) {
    for (const item of [...entries]) {
      try {
        const target = binding(job,scopes,item.plan)
        if (target !== item.target) {
          if (item.plan.scope !== 'project' || !scopes.project || !job.cwd || item.awaiting !== key(resolve(job.cwd)) ||
              item.awaiting !== key(resolve(scopes.project.root))) throw new Error('target-changed')
          item.target = target; delete item.awaiting
        }
        const actions = await apply(item.plan, item.when)
        report.actions.push(...actions)
        if (item.attempts) report.recovered = (report.recovered || 0) + 1
        if (actions.some(a => a.path && a.changed !== false && !a.dryRun)) report.writtenEntries = (report.writtenEntries || 0)+1
        state.pending.splice(state.pending.indexOf(item),1)
      } catch(error) {
        item.attempts++; item.code = reasonFor(error)
      }
      await persist()
    }
  }
  function describe(report) {
    if (!state.pending.length) return
    report.pendingCount = state.pending.length
    report.failures = state.pending.slice(0,12).map(({plan,code,attempts})=>({scope:plan.scope,topic:plan.topic,code:code || 'write-failed',attempts}))
    report.errors.push(...report.failures.map(row=>row.code))
    report.outcome = report.actions.some(a=>a.path && !a.dryRun && a.changed !== false) ? 'partial' : 'error'
    delete report.checkedThrough
  }
  return {state,stage,drain,describe}
}
