/**
 * Session projection: the memory writes this plugin recorded for one Session.
 *
 * The Session panel used to fetch these from an `auth: 'required'` browser
 * route, which a page served through a reverse proxy could not satisfy: the
 * route verified a credential of its own, independent of the page's session.
 * A projection has no second check to fail — the Host computes the value and
 * pushes it over the connection the page already authenticated — so the same
 * records reach the panel under any authority.
 *
 * A projection is a pure fold over committed events and offers no imperative
 * publish. The background writer appends nothing to the log, so the fold
 * re-reads the audit file at the turn boundaries instead, which is when those
 * writes land: a cheap stat decides whether anything changed, and an unchanged
 * signature returns the same state reference so nothing is published.
 */
import { z } from 'zod'
import { readSessionWrites } from './writes-route.mjs'
import { auditEvent } from './background.mjs'

/** Projection key the client reads. */
export const WRITES_KEY = 'agentAutoMemoryWrites'

/** Events whose arrival can follow a finished background write. */
const REFRESH_EVENTS = new Set(['turn/start', 'turn/end'])

const actionSchema = z.object({
  topic: z.string(),
  path: z.string(),
  operation: z.enum(['create', 'update']),
  bytes: z.number().optional(),
  root: z.string().optional(),
})

const cacheTally = z.object({
  requests: z.number(), measured: z.number(), readTokens: z.number(), measuredInputTokens: z.number(),
})
const routeTally = cacheTally.extend({ provider: z.string(), model: z.string() })
const cacheSummary = z.object({ latest: routeTally, total: cacheTally, models: z.array(routeTally) })

const recordSchema = z.object({
  cache: cacheTally.optional(),
  cacheSummary: cacheSummary.optional(),
  at: z.string(),
  turn: z.number().optional(),
  kind: z.string(),
  outcome: z.string(),
  ms: z.number().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  modelFallback: z.boolean().optional(),
  modelRequestFailed: z.boolean().optional(),
  preferredModel: z.string().optional(),
  modelFallbackReason: z.string().optional(),
  actions: z.array(actionSchema),
  /** A check that concluded without a write, so the panel can say so. */
  check: z.string().optional(),
  reasonCode: z.string().optional(),
  scope: z.string().optional(),
  indexOnly: z.boolean().optional(),
  pendingCount: z.number().optional(),
  recovered: z.number().optional(),
  writtenEntries: z.number().optional(),
  failures: z.array(z.object({ topic:z.string(), scope:z.string(), code:z.string(), attempts:z.number() })).optional(),
  chunksChecked: z.number().optional(),
  resumed: z.boolean().optional(),
  target: z.string().optional(),
  /** A write made by a dedicated tool rather than the background writer. */
  via: z.string().optional(),
})

export const writesStateSchema = z.object({
  sessionId: z.string(),
  signature: z.string(),
  records: z.array(recordSchema),
})

/** Identity of one result set: any change here is worth one publish. */
function signatureOf(records) {
  if (!records.length) return '0'
  return JSON.stringify(records)
}

/**
 * The writes projection for one plugin instance.
 * @param config - `maxRecords` caps how many turns the panel keeps.
 * @returns the definition to register with `ctx.sessionProjections`.
 */
export function createWritesDefinition(config = {}) {
  const max = Number.isInteger(config.maxRecords) && config.maxRecords > 0
    ? Math.min(config.maxRecords, 30) : 30
  return {
    key: WRITES_KEY,
    stateVersion: 4,
    stateSchema: writesStateSchema,
    init: (header) => ({ sessionId: String((header && header.id) || ''), signature: '', records: [] }),
    apply(state, event) {
      if (!state.sessionId || !event || !REFRESH_EVENTS.has(event.type)) return state
      const records = readSessionWrites(state.sessionId, max)
      const signature = signatureOf(records)
      // The same reference means zero downstream work: nothing is published.
      if (signature === state.signature) return state
      return { ...state, signature, records }
    },
    wire: { viewSchema: z.array(recordSchema), view: (state) => state.records },
  }
}

/**
 * Register the projection on a Host that offers it. Optional on purpose: a profile
 * without `sessionProjections` keeps the browser route and stays usable.
 * @param ctx - plugin context.
 * @param config - projection options.
 * @returns the registration once it settles, or undefined when the capability is absent.
 */
export function applyWritesProjection(ctx, config = {}) {
  if (!ctx || typeof ctx.inject !== 'function') return Promise.resolve(undefined)
  return new Promise((resolve) => {
    try {
      ctx.inject(['sessionProjections'], async (scope) => {
        try {
          const registry = scope.get('sessionProjections')
          if (!registry || typeof registry.register !== 'function') return resolve(undefined)
          // The registration belongs to the calling fiber and is released with it, so it
          // needs no effect of its own: an effect created after an await is not valid.
          const handle = await registry.register(createWritesDefinition(config))
          // Recorded once so a wired panel is provable from the audit log alone.
          try { auditEvent({ event: 'projection-registered', key: WRITES_KEY }) } catch {}
          resolve(handle)
        } catch (error) {
          try { auditEvent({ event: 'projection-failed', error: String(error && error.message ? error.message : error) }) } catch {}
          resolve(undefined)
        }
      })
    } catch (error) {
      resolve(undefined)
    }
  })
}
