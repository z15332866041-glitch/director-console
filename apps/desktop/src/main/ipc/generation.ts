import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { GenerationService } from '../services/generationService'

const project = z.object({ projectPath: z.string().min(1) })

export function registerGenerationChannels(svc: GenerationService): void {
  register(IPC.generation.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(
    IPC.generation.start,
    project.extend({
      segmentNo: z.number().int().positive(),
      prompt: z.string().min(1),
      profileId: z.string().optional()
    }),
    (input) => svc.enqueue(input)
  )
  register(IPC.generation.cancel, project.extend({ id: z.string().min(1) }), (input) => svc.cancel(input))
  register(IPC.generation.retry, project.extend({ id: z.string().min(1) }), (input) => svc.retry(input))
}
