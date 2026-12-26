import { applyCheckpoint } from './checkpoint.mjs'
import z from '@deepseek-ai/schemastery'
export const name = 'agent-auto-memory-checkpoint'
export const inject = ['sessionProjections']
export const Config = z.object({
  // These three fields affect the projection fingerprint: let the Host rebuild the fold.
  mode: z.union([z.const('strict'), z.const('trigger-aware'), z.const('manual')]).default('strict').description('检查策略'),
  triggerWords: z.array(z.string()).default([]).description('额外关键词（空列表使用内置词）'),
  detectSuspicious: z.boolean().default(true).description('检测命令直接改写记忆文件'),
  minUserTurns: z.number().min(1).max(100).step(1).default(3).description('常规检查最少间隔轮数'),
  auditHistoryLimit: z.number().min(0).max(1000).step(1).default(100).description('检查标记历史条数，0 只留最新标记'),
  maxRemembered: z.number().min(1).max(10000).step(1).default(256).description('轮末触发去重记录上限'),
  delivery: z.union([z.const('background'), z.const('inline')]).default('background').volatile()
    .description('轮末记忆总结：后台执行（默认）或主会话执行'),
  receipt: z.boolean().default(false).volatile().description('后台写入后，在下一轮开头通知我（默认关闭）'),
  lastWrite: z.string().default('').volatile().description('上次后台写入摘要（插件自动维护，供插件卡片展示）'),
})

export function apply(ctx, config = {}) {
  return applyCheckpoint(ctx, config)
}
