import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { AgentService } from '../services/agentService'
import type { LlmLike } from '../services/scriptService'

export function registerAgentChannels(svc: AgentService, getLlm: () => LlmLike): void {
  register(
    IPC.agent.chat,
    z.object({ projectPath: z.string().min(1), message: z.string().min(1) }),
    (input) => svc.chat({ ...input, llm: getLlm() })
  )
  register(
    IPC.agent.execute,
    z.object({ projectPath: z.string().min(1), tool: z.string().min(1), args: z.record(z.string(), z.unknown()) }),
    (input) => svc.execute({ projectPath: input.projectPath, tool: input.tool, args: input.args })
  )
  register(IPC.agent.history, z.object({ projectPath: z.string().min(1) }), (input) => svc.history(input))
}
