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
      profileId: z.string().optional()
    }),
    (input) => svc.create(input)
  )
  register(IPC.batch.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(IPC.batch.pause, project.extend({ id: z.string().min(1) }), (input) => svc.pause(input))
  register(IPC.batch.resume, project.extend({ id: z.string().min(1) }), (input) => svc.resume(input))
}
