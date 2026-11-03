import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { PromptService } from '../services/promptService'

export function registerPromptChannels(svc: PromptService): void {
  register(IPC.prompt.styles, z.undefined(), () => svc.listStyles())
  register(IPC.prompt.render, z.object({ projectPath: z.string().min(1), styleId: z.string().min(1) }), (input) =>
    svc.render(input)
  )
}
