import { applyCheckpoint } from './checkpoint.mjs'
import { applyMemoryTool } from './memory-tool.mjs'
import { applyBackground } from './background.mjs'
export const name = 'agent-auto-memory'
export const inject = ['tools', 'sessionProjections', 'llm']
export async function apply(ctx, config = {}) {
  applyBackground(ctx, config.background || {})
  await applyCheckpoint(ctx, config.checkpoint || {})
  applyMemoryTool(ctx, config.writer || {})
}
