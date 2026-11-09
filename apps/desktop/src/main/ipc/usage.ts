import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { UsageService } from '../services/usageService'

const base = z.object({
  projectPath: z.string().min(1),
  /** 不传 = 全项目口径；传 = 只看本集 */
  episodeId: z.string().min(1).optional(),
  from: z.string().optional(),
  to: z.string().optional()
})

export function registerUsageChannels(svc: UsageService): void {
  register(
    IPC.usage.list,
    base.extend({
      kind: z.enum(['llm', 'image', 'video', 'voice']).optional(),
      limit: z.number().int().positive().optional()
    }),
    (input) => svc.list(input)
  )
  register(IPC.usage.summary, base, (input) => svc.summary(input))
}
