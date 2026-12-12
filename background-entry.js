import { applyBackground } from './background.mjs'
export const name = 'agent-auto-memory-background'
export const inject = ['llm']
export function apply(ctx, config = {}) { return applyBackground(ctx, config) }
