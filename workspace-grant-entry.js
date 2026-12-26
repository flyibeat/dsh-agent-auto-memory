import z from '@deepseek-ai/schemastery'
import { apply } from './workspace-grant.mjs'

export const Config = z.object({
  audit: z.boolean().default(true).volatile().description('记录工作区授权与撤销日志'),
})

export const name = 'agent-auto-memory-workspace-grant'
export const inject = ['sandboxPolicy']
export { apply }
