import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { AgentService } from '../services/agentService'
import type { LlmLike } from '../services/scriptService'

export function registerAgentChannels(svc: AgentService, getLlm: () => LlmLike): void {
  register(
    IPC.agent.chat,
    z.object({ projectPath: z.string().min(1), message: z.string().min(1), episodeId: z.string().min(1).optional() }),
    (input) => svc.chat({ ...input, llm: getLlm() })
  )
  register(
    IPC.agent.execute,
    z.object({
      projectPath: z.string().min(1),
      tool: z.string().min(1),
      args: z.record(z.string(), z.unknown()),
      episodeId: z.string().min(1).optional()
    }),
    (input) => svc.execute(input)
  )
  register(
    IPC.agent.runPlan,
    z.object({
      projectPath: z.string().min(1),
      steps: z.array(z.object({ tool: z.string().min(1), args: z.record(z.string(), z.unknown()), reason: z.string().optional() })).min(1),
      runId: z.string().min(1).optional(),
      episodeId: z.string().min(1).optional()
    }),
    (input) =>
      svc.runPlan({
        projectPath: input.projectPath,
        steps: input.steps.map((s) => ({ tool: s.tool, args: s.args, reason: s.reason ?? '' })),
        runId: input.runId,
        episodeId: input.episodeId
      })
  )
  register(IPC.agent.paidAuth, z.object({ projectPath: z.string().min(1) }), (input) => svc.paidAuth(input))
  register(
    IPC.agent.grantPaid,
    z.object({
      projectPath: z.string().min(1),
      mode: z.enum(['once', 'times', 'always']),
      times: z.number().int().positive().max(99).optional()
    }),
    (input) => svc.grantPaid(input)
  )
  register(IPC.agent.history, z.object({ projectPath: z.string().min(1) }), (input) => svc.history(input))
}
