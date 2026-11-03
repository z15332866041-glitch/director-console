import { z } from 'zod'
import { IPC, ShotDraftSchema } from '@dc/contracts'
import { register } from './register'
import type { LlmLike } from '../services/scriptService'
import type { StoryboardService } from '../services/storyboardService'

const schema = z.object({
  projectPath: z.string().min(1),
  mode: z.enum(['all', 'batch']),
  sceneFrom: z.number().int().positive().optional(),
  sceneTo: z.number().int().positive().optional()
})

const saveSchema = z.object({
  projectPath: z.string().min(1),
  shots: z.array(ShotDraftSchema).min(1)
})

export function registerStoryboardChannels(svc: StoryboardService, getLlm: () => LlmLike): void {
  register(IPC.storyboard.generate, schema, (input) => svc.generate({ ...input, llm: getLlm() }))
  register(IPC.storyboard.get, z.object({ projectPath: z.string().min(1) }), ({ projectPath }) => svc.get({ projectPath }))
  register(IPC.storyboard.save, saveSchema, ({ projectPath, shots }) => svc.save({ projectPath, shots }))
  register(IPC.storyboard.validate, z.object({ projectPath: z.string().min(1) }), ({ projectPath }) =>
    svc.validate({ projectPath })
  )
  register(IPC.storyboard.lock, z.object({ projectPath: z.string().min(1) }), ({ projectPath }) =>
    svc.lock({ projectPath })
  )
}
