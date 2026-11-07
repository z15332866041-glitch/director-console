import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { BatchService } from '../services/batchService'

const project = z.object({ projectPath: z.string().min(1) })

export function registerBatchChannels(svc: BatchService): void {
  register(
    IPC.batch.create,
    project.extend({
      segmentFrom: z.number().int().positive(),
      segmentTo: z.number().int().positive(),
      profileId: z.string().optional(),
      /** 不传 = 默认集（第 1 集）；多集之后批量必须限定在集内，避免跨集串段 */
      episodeId: z.string().min(1).optional()
    }),
    (input) => svc.create(input)
  )
  register(IPC.batch.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(IPC.batch.pause, project.extend({ id: z.string().min(1) }), (input) => svc.pause(input))
  register(IPC.batch.resume, project.extend({ id: z.string().min(1) }), (input) => svc.resume(input))
}
