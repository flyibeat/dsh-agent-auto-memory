import { setReceipt } from './settings-state.mjs'
import { auditEvent } from './background.mjs'
import z from '@deepseek-ai/schemastery'

export const name = 'agent-auto-memory-root'
export const inject = ['settings']

export const Config = z.object({
  receipt: z.boolean().default(true).description('后台写入后，在下一轮开头由模型用一句话告知用户已写入哪些文件'),
})

export function apply(ctx, config = {}) {
  const read = (value) => setReceipt((value || config || {}).receipt !== false)
  read(config)
  const available = typeof ctx.settings?.installSection === 'function'
  if (!available) {
    auditEvent({ event: 'settings-section', available: false, ok: false, error: 'settings service unavailable' })
    return
  }
  try {
    ctx.settings.installSection(ctx, 'agent-auto-memory', Config, config, {
      setSource: (source) => { const current = typeof source === 'function' ? source() : source; read(current) },
      onChange: () => {},
    })
    auditEvent({ event: 'settings-section', available: true, ok: true, namespace: 'agent-auto-memory' })
  } catch (error) {
    auditEvent({ event: 'settings-section', available: true, ok: false, error: String(error && error.message) })
    ctx.logger?.warn?.('[agent-auto-memory-root] settings section failed: ' + String(error))
  }
}
