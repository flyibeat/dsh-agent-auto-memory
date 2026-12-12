import { applyBackground } from './background.mjs'
import { applyWritesRoute } from './writes-route.mjs'
export const name = 'agent-auto-memory-background'
export const inject = ['llm', 'settings']
export function apply(ctx, config = {}) {
  // The Session panel reads the same records the writer produces, served from the audit log.
  applyWritesRoute(ctx)
  return applyBackground(ctx, config)
}
