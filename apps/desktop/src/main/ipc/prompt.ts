import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { PromptService } from '../services/promptService'
import type { LlmLike } from '../services/scriptService'

export function registerPromptChannels(svc: PromptService, getLlm: () => LlmLike): void {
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
  register(IPC.prompt.consistency, z.object({ projectPath: z.string().min(1) }), ({ projectPath }) =>
    svc.consistency({ projectPath })
  )
  register(IPC.prompt.exportDraft, z.object({ projectPath: z.string().min(1) }), ({ projectPath }) =>
    svc.exportDraft({ projectPath })
  )
  register(
    IPC.prompt.diff,
    z.object({ projectPath: z.string().min(1), no: z.number().int().positive() }),
    (input) => svc.diff(input)
  )
  register(
    IPC.prompt.chatEdit,
    z.object({
      projectPath: z.string().min(1),
      no: z.number().int().positive(),
      instruction: z.string().min(1)
    }),
    (input) => svc.rewrite({ ...input, llm: getLlm() })
  )
}
