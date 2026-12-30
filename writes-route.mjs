/**
 * Read a Session summary or a page of the local plugin history.
 *
 * Both surfaces read the same audit; only the plugin page asks for all Sessions.
 */
import fs from 'node:fs'
import { auditEvent, isConfirmedNoNew, isWrittenAction } from './background.mjs'
import { tokenUsage } from './model-policy.mjs'
import { reasonFor } from './write-queue.mjs'
import os from 'node:os'
import path from 'node:path'

export const ROUTE = '/plugins/dsh-agent-auto-memory/writes'
export const MAX_RECORDS = 30
export const MAX_AUDIT_LINES = 4000
const SKIP_CODES = new Set([
  'empty-transcript', 'turn-incomplete', 'range-unavailable', 'checkpoint-unverified',
  'over-budget', 'entry-limit', 'already-checked', 'background-unavailable',
  'chunk-limit', 'chunk-size-too-small',
])

function dshHome() {
  const value = process.env.DSH_HOME
  return path.resolve(value && value.trim() ? value.trim() : path.join(os.homedir(), '.dsh'))
}

function auditFile() {
  return path.join(dshHome(), 'logs', 'agent-auto-memory-background.jsonl')
}

/** Compact one action for the panel; the audit file keeps the full entry. */
function actionRow(action) {
  const bytes = Number.isFinite(action && action.bytes) ? action.bytes : undefined
  return {
    topic: String((action && action.topic) || ''),
    path: String((action && action.path) || ''),
    operation: action && action.operation === 'create' ? 'create' : 'update',
    ...(bytes === undefined ? {} : { bytes }),
    ...(action && action.root ? { root: String(action.root) } : {}),
  }
}

/**
 * The cursor is an exclusive physical line offset. Appending live records
 * cannot shift an already opened page or make the next page repeat its rows.
 */
export function readAllWrites(limit = MAX_RECORDS) {
  return readWritesPage(limit).records
}

function isLegacyFixture(row) {
  return row.sessionId === 'main' && row.event === 'inline-write' && row.tool === 'write_project_memory' &&
    row.path === '.agents/topics/工具写.md' && row.bytes === 7 && row.operation === 'create' &&
    typeof row.root === 'string' && /(?:^|[\\/])amem-project-[a-z0-9]+$/i.test(row.root)
}

// Only new inference attempts carry an own `usage` field. A null value means the request was
// made but the adapter did not supply counters. Legacy audit rows remain readable, not zero hits.
function usageAttempts(row) {
  if (row?.event !== 'finished' || !Array.isArray(row.modelAttempts)) return []
  return row.modelAttempts.filter(a => a && typeof a.provider === 'string' && typeof a.model === 'string' && Object.hasOwn(a, 'usage'))
}

function tally() {
  return { requests: 0, measured: 0, readTokens: 0, measuredInputTokens: 0 }
}

// DSH counts uncached input, cache reads and cache writes separately. Never average percentages.
function accumulate(total, usage) {
  total.requests++
  if (usage?.inputTokens === undefined || usage.cacheReadTokens === undefined) return
  const input = usage.inputTokens + usage.cacheReadTokens + (usage.cacheWriteTokens ?? 0)
  if (!input || !Number.isSafeInteger(total.measuredInputTokens + input)) return
  total.measured++
  total.readTokens += usage.cacheReadTokens
  total.measuredInputTokens += input
}

function checkUsage(row) {
  const attempts = usageAttempts(row)
  if (!attempts.length) return undefined
  const total = tally()
  for (const a of attempts) accumulate(total, tokenUsage(a.usage))
  return total
}

// Summaries are derived, never checkpointed back into the audit. Keep the page cursor and the
// panel's record limit independent of totals. No second read, no provider payloads in the view.
function cacheSummary(lines, sessionId) {
  const total = tally()
  const routes = new Map()
  const owner = sessionId === undefined ? undefined : JSON.stringify(sessionId)
  let latest
  for (const line of lines) {
    if (!line.includes('"usage"') || (owner && !line.includes(owner))) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    if (typeof row?.sessionId !== 'string' || !row.sessionId.trim() || (owner && row.sessionId !== sessionId)) continue
    for (const { provider, model, usage } of usageAttempts(row)) {
      const counters = tokenUsage(usage)
      const key = JSON.stringify([provider, model])
      if (!routes.has(key)) routes.set(key, { provider, model, ...tally() })
      latest = { provider, model, ...tally() }
      accumulate(latest, counters)
      accumulate(routes.get(key), counters)
      accumulate(total, counters)
    }
  }
  return latest ? { latest, total, models: [...routes.values()] } : undefined
}

export function readWritesPage(limit = MAX_RECORDS, before = undefined) {
  const want = Math.max(1, Math.min(Number.isInteger(limit) ? limit : MAX_RECORDS, MAX_RECORDS))
  let text
  try {
    text = fs.readFileSync(auditFile(), 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { records: [], nextBefore: null }
    throw error
  }
  const lines = text.split('\n')
  const cut = Number.isSafeInteger(before) && before > 0 ? Math.min(before, lines.length) : lines.length
  // The history overview is shown on the first page only, including reports beyond that page.
  const summary = before === undefined ? cacheSummary(lines) : undefined
  const overview = summary ? { cacheSummary: summary } : {}
  const out = []
  for (let index = cut - 1; index >= 0; index -= 1) {
    let row
    try { row = JSON.parse(lines[index]) } catch { continue }
    if (!row || typeof row.sessionId !== 'string' || !row.sessionId.trim() || isLegacyFixture(row)) continue
    const record = toRecord(row)
    if (record === undefined) continue
    if (out.length === want) return { records: out, nextBefore: index + 1, ...overview }
    out.push({ ...record, sessionId: row.sessionId })
  }
  return { records: out, nextBefore: null, ...overview }
}

/**
 * One audit row as the panel and the plugin page render it, or undefined for a row
 * neither surface shows. One conversion keeps the two lists from drifting apart.
 * @param row - parsed audit line.
 * @returns the compact record, or undefined.
 */
function toRecord(row) {
  if (!row || typeof row !== 'object') return undefined
  const common = { at: String(row.at || ''), ...(Number.isSafeInteger(row.turn) ? { turn: row.turn } : {}) }
  if (row.event === 'inline-write') {
    const actions = Array.isArray(row.actions) ? row.actions.filter(isWrittenAction) : [row].filter(isWrittenAction)
    if (!actions.length) return undefined
    return {
      ...common,
      kind: 'inline',
      outcome: 'written',
      via: String(row.tool || 'tool'),
      actions: actions.map((action) => actionRow({ ...action, topic: action.topic || action.path })),
    }
  }
  if (row.event === 'check-done') {
    // Older inline rows did not prove the reply belonged to a real check.
    const outcome = row.outcome === 'no-new' && row.decision !== 'inline-check' ? 'unverified' : String(row.outcome || '')
    return {
      ...common,
      kind: 'check',
      outcome,
      check: outcome,
      actions: [],
    }
  }
  if (row.event === 'memory-maintenance') {
    const actions = Array.isArray(row.actions) ? row.actions.filter(isWrittenAction).map(actionRow) : []
    if (row.outcome === 'optimized' && !actions.length) return undefined
    return { ...common, kind: 'maintenance', outcome: String(row.outcome || ''), target: String(row.target || ''),
      ...(row.indexOnly ? {indexOnly:true} : {}), reasonCode: reasonFor(row.reasonCode),
      ...(row.scope === 'project' || row.scope === 'personal' ? {scope:row.scope} : {}), actions }
  }
  if (row.event !== 'finished') return undefined
  const last = Array.isArray(row.modelAttempts) ? row.modelAttempts.at(-1) : undefined
  const route = last || row.model
  const cache = checkUsage(row)
  const writes = Array.isArray(row.actions) ? row.actions.filter(isWrittenAction) : []
  const actions = writes.flatMap((action) => isWrittenAction(action.index) ? [action, action.index] : [action])
  const failures = Array.isArray(row.failures) ? row.failures.slice(0,12).map(f=>({
    topic: typeof f?.topic === 'string' && /^[^/\\\r\n]+\.md$/.test(f.topic) ? f.topic.slice(0,160) : '',
    scope: f?.scope === 'project' ? 'project' : 'personal', code: reasonFor(f?.code),
    attempts: Number.isSafeInteger(f?.attempts) ? f.attempts : 0,
  })) : []
  const counts = Object.fromEntries(['pendingCount','writtenEntries','recovered'].flatMap(k=>
    Number.isSafeInteger(row[k]) && row[k]>0 ? [[k,row[k]]] : []))
  let outcome = String(row.outcome || '')
  let reasonCode = SKIP_CODES.has(row.reasonCode) ? row.reasonCode : undefined
  if (row.errors?.length) {
    outcome = actions.length ? 'partial' : 'error'
    reasonCode = reasonFor(row.errors[0])
  }
  else if (outcome === 'no-new' && !isConfirmedNoNew(row)) {
    if (row.reason === 'empty-transcript') { outcome = 'skipped'; reasonCode = 'empty-transcript' }
    else outcome = 'unverified'
  } else if (outcome === 'written' && !actions.length) outcome = 'unverified'
  return {
    ...common,
    kind: actions.length ? String(row.kind || 'background') : 'check',
    outcome,
    ...(!actions.length ? { check: outcome } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    ...(Number.isSafeInteger(row.chunksChecked) && row.chunksChecked > 0 ? { chunksChecked: row.chunksChecked } : {}),
    ...(row.resumed === true ? { resumed: true } : {}),
    ...(Number.isFinite(row.ms) ? { ms: row.ms } : {}),
    ...(cache ? { cache } : {}),
    ...(route?.model ? { model: String(route.model) } : {}),
    ...(route?.provider ? { provider: String(route.provider) } : {}),
    ...(last?.status === 'error' ? { modelRequestFailed: true } : {}),
    ...(row.modelFallback && row.preferredModel ? {
      modelFallback: true, preferredModel: row.preferredModel.provider + '/' + row.preferredModel.model,
      modelFallbackReason: String(row.modelFallbackReason || 'unavailable'),
    } : {}),
    ...counts, ...(failures.length ? { failures } : {}),
    actions: actions.map(actionRow),
  }
}

/**
 * Records of this Session, newest first.
 * @param sessionId - Session to filter on.
 * @param limit - Maximum records returned.
 * @returns records; an unreadable audit file yields none, never a throw.
 */
export function readSessionWrites(sessionId, limit = MAX_RECORDS) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) return []
  const want = Math.max(1, Math.min(Number.isInteger(limit) ? limit : MAX_RECORDS, MAX_RECORDS))
  let text
  try {
    text = fs.readFileSync(auditFile(), 'utf8')
  } catch {
    return []
  }
  const lines = text.split('\n').filter(Boolean)
  const tail = lines.length > MAX_AUDIT_LINES ? lines.slice(-MAX_AUDIT_LINES) : lines
  const out = []
  for (let index = tail.length - 1; index >= 0 && out.length < want; index -= 1) {
    let row
    try { row = JSON.parse(tail[index]) } catch { continue }
    if (!row || row.sessionId !== sessionId) continue
    const record = toRecord(row)
    if (record !== undefined) out.push(record)
  }
  // Retain the array wire contract shared by the projection and older authenticated routes.
  const summary = out.length ? cacheSummary(lines, sessionId) : undefined
  if (summary) out[0].cacheSummary = summary
  return out
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

/** Request handler for GET /plugins/dsh-agent-auto-memory/writes?sessionId=… */
const announced = new Set()

/** Record the first panel fetch per Session, so the panel is provably wired. */
function announce(sessionId) {
  if (announced.has(sessionId)) return
  announced.add(sessionId)
  try { auditEvent({ event: 'panel-fetch', sessionId }) } catch {}
}

export function writesHandler(req, res) {
  try {
    const url = new URL(String(req && req.url ? req.url : '/'), 'http://localhost')
    const sessionId = url.searchParams.get('sessionId') || ''
    const limit = Number.parseInt(url.searchParams.get('limit') || '', 10)
    const size = Number.isInteger(limit) ? limit : MAX_RECORDS
    // The plugin page asks for every Session; the panel asks for its own.
    if (url.searchParams.get('all') === '1') {
      const cursor = url.searchParams.get('before')
      const before = cursor === null ? undefined : Number(cursor)
      if (cursor !== null && (!/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(before))) {
        sendJson(res, 400, { error: 'invalid-history-cursor' })
        return
      }
      const page = readWritesPage(size, before)
      sendJson(res, 200, { scope: 'all', count: page.records.length, ...page })
      return
    }
    if (sessionId) announce(sessionId)
    const records = readSessionWrites(sessionId, size)
    sendJson(res, 200, { sessionId, count: records.length, records })
  } catch (error) {
    sendJson(res, 500, { error: String(error && error.message ? error.message : error) })
  }
}

/** Register the route on the Host web server; absent service means nothing to do. */
/** Anonymous diagnostic route: what URL the browser computed, and whether it reaches the Host at all. */
export const PROBE_ROUTE = '/plugins/dsh-agent-auto-memory/panel-probe'

export function applyWritesRoute(ctx) {
  if (!ctx || typeof ctx.inject !== 'function') return
  try {
    ctx.inject(['webServer'], (webCtx) => {
      if (!webCtx || !webCtx.webServer || typeof webCtx.webServer.register !== 'function') return
      let reject = () => undefined
      const connection = ctx.get && ctx.get('connection')
      if (connection && typeof connection.requestRejection === 'function') {
        reject = (req) => connection.requestRejection(req)
      }
      webCtx.effect(() => webCtx.webServer.register({
        kind: 'exact',
        path: PROBE_ROUTE,
        auth: 'anonymous',
        handler: (req, res) => {
          try {
            const url = new URL(String((req && req.url) || '/'), 'http://localhost')
            auditEvent({ event: 'panel-probe',
              base: String(url.searchParams.get('base') || '').slice(0, 200),
              target: String(url.searchParams.get('target') || '').slice(0, 200),
              hasBoot: url.searchParams.get('boot') === '1',
              origin: String((req && req.headers && req.headers.origin) || '') })
          } catch {}
          sendJson(res, 200, { ok: true })
        },
      }), 'agent-auto-memory: panel probe route')
      // Facts about the real browser request, so a 401 can be attributed instead of guessed:
      // whether the credential arrived at all, and what the connection provider said about it.
      try {
        webCtx.on('webserver/request', async (req, res, next) => {
          try {
            const pathname = String((req && req.url) || '').split('?')[0]
            if (pathname !== ROUTE) return await next()
            const headers = (req && req.headers) || {}
            const cookie = headers.cookie || ''
            const names = cookie ? cookie.split(';').map((part) => part.split('=')[0].trim()).filter(Boolean) : []
            let verdict = 'no-connection'
            const live = ctx.get && ctx.get('connection')
            const auth = live && live.authentication
            if (auth && typeof auth.authenticate === 'function') {
              try {
                const outcome = auth.authenticate({
                  headers, method: req.method, url: new URL(String(req.url), 'http://127.0.0.1'),
                  transport: 'http', socket: req.socket,
                })
                verdict = outcome && outcome.rejection ? 'rejected:' + String(outcome.rejection) : outcome && outcome.peer ? 'peer' : 'undefined'
              } catch (error) { verdict = 'threw:' + String(error && error.message ? error.message : error) }
            }
            try {
              auditEvent({ event: 'panel-request', hasCookie: Boolean(cookie), cookieNames: names.join(','),
                origin: String(headers.origin || ''), secFetchSite: String(headers['sec-fetch-site'] || ''),
                host: String(headers.host || ''), verdict })
            } catch {}
          } catch {}
          return await next()
        })
      } catch {}
      webCtx.effect(() => webCtx.webServer.register({
        kind: 'exact',
        path: ROUTE,
        auth: 'required',
        handler: (req, res, peer) => {
          if (peer !== undefined && peer && peer.signal && peer.signal.aborted) {
            sendJson(res, 401, { error: 'unauthorized' })
            return
          }
          let denied
          try { denied = peer !== undefined ? undefined : reject(req) } catch { denied = 503 }
          if (denied !== undefined) {
            sendJson(res, denied, { error: denied === 401 ? 'unauthorized' : 'forbidden' })
            return
          }
          writesHandler(req, res)
        },
      }), 'agent-auto-memory: session writes route')
    })
  } catch {
    /* The route is optional: a profile without the web server keeps working. */
  }
}
