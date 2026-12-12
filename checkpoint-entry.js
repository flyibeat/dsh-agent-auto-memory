import { applyCheckpoint } from './checkpoint.mjs'
import { setReceipt } from './settings-state.mjs'
import z from '@deepseek-ai/schemastery'
export const name = 'agent-auto-memory-checkpoint'
export const inject = ['sessionProjections']
export const Config = z.object({
  receipt: z.boolean().default(true).volatile().description('后台写入后，下一轮开头由模型用一句话告知用户已写入哪些文件'),
  lastWrite: z.string().default('').volatile().description('上次后台写入摘要（插件自动维护，供插件卡片展示）'),
})

function readReceipt(config) {
  const value = config && config.receipt
  const plain = value && typeof value.get === 'function' ? value.get() : value
  return setReceipt(plain !== false)
}

export function apply(ctx, config = {}) {
  readReceipt(config)
  try { ctx.on('loader/volatile-update', () => readReceipt(config)) } catch (error) {}
  return applyCheckpoint(ctx, config)
}
