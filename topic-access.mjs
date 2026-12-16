/** Count successful file reads only. Neither prompt matches nor maintenance scans are accesses. */
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { isMainMemorySession } from './memory-scope.mjs'

function readPath(name, args) {
  if (!['read','ops_inspect_local_file','read_file'].includes(name)) return
  try { if (typeof args === 'string') args = JSON.parse(args) } catch { return }
  const file = args?.file_path || args?.path
  if (typeof file !== 'string' || !file.endsWith('.md') || !file.includes('topics')) return
  return file
}

export function createReadTracker() {
  const calls = new WeakMap(), hits = new WeakMap()
  function observe(session,event) {
    if (!isMainMemorySession(session)) return
    const data = event.data || {}
    let file, error
    if (event.type === 'tool/call') {
      const target = readPath(data.name,data.arguments)
      if (target && data.callId) {
        if (!calls.has(session)) calls.set(session,new Map())
        calls.get(session).set(data.callId,target)
      }
      return
    } else if (event.type === 'tool/result') {
      const m = data.message, id = m?.toolCallId
      file = calls.get(session)?.get(id); calls.get(session)?.delete(id)
      error = m?.isError || m?.status === 'error'
    } else if (event.type === 'tool/ptc-dispatch') {
      file = readPath(data.name,data.arguments)
      error = data.isError !== false || (data.status != null && data.status !== 'completed')
    }
    if (!file || error) return
    const cwd = session.header.cwd
    if (!cwd && !isAbsolute(file)) return
    const target = file.startsWith('~/') ? resolve(homedir(),file.slice(2)) : resolve(cwd || '.',file)
    if (!hits.has(session)) hits.set(session,new Set())
    hits.get(session).add(target)
  }
  function take(session, scopes) {
    const targets = hits.get(session) || []
    hits.delete(session); calls.delete(session)
    const rows = []
    for (const scope of [scopes.shared,scopes.project].filter(Boolean)) {
      const prefix = scope.scope === 'personal' ? 'topics/' : '.agents/topics/'
      const used = Array.from(targets, file=>relative(scope.root,file).split(sep).join('/'))
        .filter(p=>p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      if (used.length) rows.push({...scope, used})
    }
    return rows
  }
  return {observe, take, has:session=>hits.has(session)}
}
