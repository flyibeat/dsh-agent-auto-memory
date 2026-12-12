import { setReceipt } from './settings-state.mjs'
import z from '@deepseek-ai/schemastery'

export const name = 'agent-auto-memory-root'
export const inject = ['settings']

export const Config = z.object({
  receipt: z.boolean().default(true).description('后台写入后，在下一轮开头由模型用一句话告知用户已写入哪些文件'),
})

export function apply(ctx, config = {}) {
  const read = (value) => setReceipt((value || config || {}).receipt !== false)
  read(config)
  if (typeof ctx.settings?.installSection !== 'function') return
  try {
    ctx.settings.installSection(ctx, 'agent-auto-memory', Config, config, {
      setSource: (source) => { const current = typeof source === 'function' ? source() : source; read(current) },
      onChange: () => {},
    })
  } catch (error) {
    ctx.logger?.warn?.('[agent-auto-memory-root] settings section failed: ' + String(error))
  }
}
