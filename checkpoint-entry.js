import { applyCheckpoint } from './checkpoint.mjs'
import { setReceipt } from './settings-state.mjs'
import z from '@deepseek-ai/schemastery'
export const name = 'agent-auto-memory-checkpoint'
export const inject = ['sessionProjections']
export const Config = z.object({
  receipt: z.boolean().default(true).description('后台写入后，下一轮开头由模型用一句话告知用户已写入哪些文件'),
})

export function apply(ctx, config = {}) {
  setReceipt(config && config.receipt !== false)
  return applyCheckpoint(ctx, config)
}
