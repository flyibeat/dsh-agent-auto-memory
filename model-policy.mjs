/** One routing decision per scheduled check. No model credentials or transcript text in diagnostics. */
export function setting(value) {
  return typeof value?.get === 'function' ? value.get() : value
}

function route(value) {
  if (typeof value?.provider !== 'string' || typeof value?.model !== 'string') return
  if (value.provider.trim() && value.model.trim()) return { provider: value.provider, model: value.model }
}

export function modelPlan(config, current) {
  const session = route(current)
  const timeout = setting(config.modelTimeoutMs)
  const fixed = route(setting(config.model))
  const effort = setting(config.reasoningEffort)
  const distinct = fixed && session && (fixed.provider !== session.provider || fixed.model !== session.model)
  return {
    preferred: fixed || session, session, fixed: !!fixed,
    allowFallback: !!distinct && setting(config.fallbackToSession) !== false,
    effort: typeof effort === 'string' && effort.trim() ? effort.trim() : undefined,
    timeoutMs: Number.isSafeInteger(timeout) && timeout > 0 ? timeout : 90000,
  }
}

function failureCode(error) {
  const code = error?.code
  if (code === 'TIMEOUT' || code === 'ETIMEDOUT' || error?.name === 'TimeoutError' || error?.status === 408) return 'timeout'
  if (code === 'RATE_LIMIT' || code === 'HTTP_429' || error?.status === 429 || error?.statusCode === 429) return 'rate-limit'
  if (code === 'ABORTED' || error?.name === 'AbortError') return 'cancelled'
  if (['EMPTY_RESPONSE', 'MALFORMED_RESPONSE', 'INVALID_RESPONSE'].includes(code)) return 'invalid-output'
  return 'unavailable'
}

class ModelError extends Error {
  constructor(reason) {
    super('memory-model: ' + reason)
    this.reason = reason
  }
}

// Copy counters only, never the provider's raw usage object. Missing cache reads are not zero hits.
export function tokenUsage(value) {
  if (!value || typeof value !== 'object') return null
  const usage = {}
  for (const field of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']) {
    const count = value[field]
    if (count === undefined) continue
    if (!Number.isSafeInteger(count) || count < 0) return null
    usage[field] = count
  }
  return Object.keys(usage).length ? usage : null
}

async function request(llm, input, attempt, effort, timeoutMs, validate) {
  const controller = new AbortController()
  const { signal } = controller
  const { provider, model } = attempt
  let timer
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new ModelError('timeout'))
      controller.abort()
    }, timeoutMs)
  })
  async function collect() {
    // The active Session can use any route. Never force an unsupported effort onto it.
    if (effort && typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model, signal)
      if (!info?.reasoning?.efforts?.some(item => item.id === effort)) {
        attempt.unsupportedEffort = effort
        effort = undefined
      }
    }
    signal.throwIfAborted()
    if (effort) attempt.reasoningEffort = effort
    const text = []
    // Model discovery can fail before inference. Only count calls that reach the stream.
    attempt.usage = null
    for await (const part of llm.stream({ ...input, provider, model, signal, ...(effort ? { reasoningEffort: effort } : {}) })) {
      signal.throwIfAborted()
      // DSH reports cumulative snapshots. Retain the last, including usage before a failed finish.
      if (part?.type === 'usage' || (part?.type === 'finish' && !attempt.usage)) {
        attempt.usage = tokenUsage(part.usage) ?? attempt.usage
      }
      if (part?.type === 'text-delta') text.push(part.text)
      if (part?.type === 'error') throw new ModelError(failureCode(part.error))
      if (part?.type !== 'finish') continue
      const reason = part.reason
      if (reason?.kind === 'error') throw new ModelError(failureCode(reason.failure))
      if (reason?.kind === 'aborted') throw new ModelError(failureCode(reason.failure) === 'timeout' ? 'timeout' : 'cancelled')
      if (reason?.kind !== 'stop') throw new ModelError('invalid-output')
    }
    signal.throwIfAborted()
    try { return validate(text.join('')) } catch { throw new ModelError('invalid-output') }
  }
  try {
    return await Promise.race([collect(), deadline])
  } catch (error) {
    // Adapter errors and JSON parser diagnostics can contain request or response fragments.
    throw error instanceof ModelError ? error : new ModelError(failureCode(error))
  } finally {
    clearTimeout(timer)
  }
}

/** Retry only the failing inference, never the write. Once routed to the Session, stay there for this job. */
export async function decide(llm, plan, input, validate, report) {
  if (!plan.preferred) throw new Error('no-model-selection')
  report.preferredModel = plan.preferred
  report.modelFallback ??= false
  report.modelAttempts ??= []
  const chunk = (report.chunksChecked || 0) + 1
  for (;;) {
    const selected = report.modelFallback ? plan.session : plan.preferred
    const source = report.modelFallback ? 'fallback' : plan.fixed ? 'fixed' : 'session'
    const attempt = { chunk, source, ...selected }
    report.modelAttempts.push(attempt)
    try {
      const result = await request(llm, input, attempt, report.modelFallback ? undefined : plan.effort, plan.timeoutMs, validate)
      attempt.status = 'ok'
      report.model = selected
      return result
    } catch (error) {
      attempt.status = 'error'
      attempt.reason = error.reason
      if (error.reason === 'cancelled' || !plan.allowFallback || report.modelFallback) throw error
      report.modelFallback = true
      report.modelFallbackReason = error.reason
    }
  }
}

export function modelSummary(report) {
  const last = report.modelAttempts?.at(-1)
  if (!last) return ''
  const label = last.provider + '/' + last.model + (last.reasoningEffort ? ' · ' + last.reasoningEffort : '')
  return label + (report.modelFallback ? ' · 已回退到会话模型' : '') + (last.status !== 'ok' ? ' · 请求失败' : '')
}
