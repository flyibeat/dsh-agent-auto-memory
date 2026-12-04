import { applyCheckpoint } from './checkpoint.mjs'
export const name = 'agent-auto-memory-checkpoint'
export const inject = ['sessionProjections']
export function apply(ctx, config = {}) { return applyCheckpoint(ctx, config) }
