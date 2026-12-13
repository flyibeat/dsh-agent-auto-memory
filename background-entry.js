import { applyBackground } from './background.mjs'
import { applyWritesRoute } from './writes-route.mjs'
import { applyWritesProjection } from './writes-projection.mjs'

export const name = 'agent-auto-memory-background'
export const inject = ['llm', 'settings']

export function apply(ctx, config = {}) {
  // The Session panel reads the same records the writer produces, served from the audit log.
  // The route stays for a Host without projections; the projection is what reaches a proxied page,
  // because it carries no credential check of its own.
  applyWritesRoute(ctx)
  // Registration is optional and asynchronous; it must not become this plugin's effect value.
  applyWritesProjection(ctx, config.projection || {}).catch((error) => {
    ctx.logger?.warn?.('[agent-auto-memory] writes projection failed: ' + String(error))
  })
  return applyBackground(ctx, config)
}
