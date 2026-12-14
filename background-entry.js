import z from '@deepseek-ai/schemastery'
import { applyBackground } from './background.mjs'
import { applyWritesRoute } from './writes-route.mjs'
import { applyWritesProjection } from './writes-projection.mjs'

export const name = 'agent-auto-memory-background'
export const inject = ['llm', 'settings']

// Expose the original background.model shape. A single Host mutation replaces both IDs and clears the old effort.
export const Config = z.object({
  model: z.object({ provider: z.string(), model: z.string() })
    .default({ provider: '', model: '' }).volatile().description('记忆提取模型（留空跟随会话）'),
  reasoningEffort: z.string().default('').volatile().description('思考强度（留空使用模型默认值）'),
  fallbackToSession: z.boolean().default(true).volatile().description('指定模型调用失败时回退到会话模型'),
  lastModel: z.string().default('').volatile().description('最近使用的记忆提取模型，插件自动维护'),
})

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
