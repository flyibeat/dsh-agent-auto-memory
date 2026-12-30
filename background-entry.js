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
  stableSessionId: z.boolean().default(true).volatile().description('后台提取使用独立稳定的会话 ID（不兼容时可关闭）'),
  lastModel: z.string().default('').volatile().description('最近使用的记忆提取模型，插件自动维护'),
  autoMaintain: z.boolean().default(true).volatile().description('自动整理记忆与索引'),
  dryRun: z.boolean().default(false).volatile().description('后台只预演，不写入记忆'),
  modelTimeoutMs: z.number().min(1).step(1).default(90000).volatile().description('单次提取超时（毫秒）'),
  maxTranscriptChars: z.number().min(5).step(1).default(6000).volatile().description('每块对话材料上限'),
  maxEntries: z.number().min(1).max(8).step(1).default(4).volatile().description('每块最多提取条数'),
  maxChunksPerCheck: z.number().min(1).max(8).step(1).default(4).volatile().description('每次检查最多处理块数'),
  hotLimit: z.number().min(1).step(1).default(48).volatile().description('常驻索引最多条数，仍受根文件字节预算约束'),
  isolateDays: z.number().min(0).step(1).default(180).volatile().description('冷主题隔离天数（0 关闭，不删除）'),
  // Older profiles can veto the checkpoint's choice. Expose a way to clear this veto.
  receipt: z.union([z.const('none'), z.const('next-turn')]).default('next-turn').volatile().description('是否允许轮末检查发送已启用的通知'),
  delivery: z.union([z.const('inline'), z.const('background')]).default('background').volatile().description('允许接收后台任务（兼容旧设置）'),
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
