import { applyCheckpoint } from './checkpoint.mjs'
import { applyMemoryTool } from './memory-tool.mjs'
export const name = 'agent-auto-memory'
export const inject = ['tools', 'sessionProjections']
export async function apply(ctx, config = {}) {
  await applyCheckpoint(ctx, config.checkpoint || {})
  applyMemoryTool(ctx, config.writer || {})
}
