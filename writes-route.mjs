/**
 * Browser route: the memory writes this plugin recorded for one Session.
 *
 * The Session panel reads it to show what the background writer put on disk,
 * so the records stay readable even when the next turn never arrives. Source of
 * truth is the audit log the background component already appends to.
 */
import fs from 'node:fs'
import { auditEvent } from './background.mjs'
import os from 'node:os'
import path from 'node:path'

export const ROUTE = '/plugins/dsh-agent-auto-memory/writes'
export const MAX_RECORDS = 30
export const MAX_AUDIT_LINES = 4000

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
 * Records of this Session's finished background jobs, newest first.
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
    // A tool write: shown exactly like a background write, marked as inline.
    if (row.event === 'inline-write') {
      out.push({
        at: String(row.at || ''),
        kind: 'inline',
        outcome: 'written',
        via: String(row.tool || 'tool'),
        actions: [{ topic: String(row.topic || row.path || ''), path: String(row.path || ''),
          operation: row.operation === 'create' ? 'create' : 'update',
          ...(Number.isFinite(row.bytes) ? { bytes: row.bytes } : {}),
          ...(row.root ? { root: String(row.root) } : {}) }],
      })
      continue
    }
    // A check that concluded without a write, so a long session never looks idle.
    if (row.event === 'check-done') {
      out.push({
        at: String(row.at || ''),
        turn: Number.isInteger(row.turn) ? row.turn : undefined,
        kind: 'check',
        outcome: String(row.outcome || ''),
        check: String(row.outcome || ''),
        actions: [],
      })
      continue
    }
    if (row.event !== 'finished') continue
    const actions = Array.isArray(row.actions) ? row.actions.filter((one) => one && one.path) : []
    // A background check that concluded nothing was worth recording still ran: show it,
    // otherwise a long session looks idle exactly when the check was working.
    if (!actions.length) {
      out.push({
        at: String(row.at || ''),
        turn: Number.isInteger(row.turn) ? row.turn : undefined,
        kind: 'check',
        outcome: String(row.outcome || ''),
        check: String(row.outcome || ''),
        actions: [],
      })
      continue
    }
    out.push({
      at: String(row.at || ''),
      turn: Number.isInteger(row.turn) ? row.turn : undefined,
      kind: String(row.kind || ''),
      outcome: String(row.outcome || ''),
      ...(Number.isFinite(row.ms) ? { ms: row.ms } : {}),
      ...(row.model && row.model.model ? { model: String(row.model.model) } : {}),
      actions: actions.map(actionRow),
    })
  }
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
    if (sessionId) announce(sessionId)
    const records = readSessionWrites(sessionId, Number.isInteger(limit) ? limit : MAX_RECORDS)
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
