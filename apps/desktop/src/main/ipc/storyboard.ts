import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { LlmLike } from '../services/scriptService'
import type { StoryboardService } from '../services/storyboardService'

const schema = z.object({
  projectPath: z.string().min(1),
  mode: z.enum(['all', 'batch']),
  sceneFrom: z.number().int().positive().optional(),
  sceneTo: z.number().int().positive().optional()
})

export function registerStoryboardChannels(svc: StoryboardService, getLlm: () => LlmLike): void {
  register(IPC.storyboard.generate, schema, (input) => svc.generate({ ...input, llm: getLlm() }))
}
