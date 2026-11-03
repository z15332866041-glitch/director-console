import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { PromptService } from '../services/promptService'

export function registerPromptChannels(svc: PromptService): void {
  register(IPC.prompt.styles, z.undefined(), () => svc.listStyles())
  register(IPC.prompt.render, z.object({ projectPath: z.string().min(1), styleId: z.string().min(1) }), (input) =>
    svc.render(input)
  )
  register(IPC.prompt.list, z.object({ projectPath: z.string().min(1) }), ({ projectPath }) => svc.list({ projectPath }))
  register(
    IPC.prompt.save,
    z.object({ projectPath: z.string().min(1), no: z.number().int().positive(), text: z.string().min(1) }),
    (input) => svc.save(input)
  )
}
