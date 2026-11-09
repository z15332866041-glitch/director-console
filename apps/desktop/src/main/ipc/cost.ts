import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { CostService } from '../services/costService'

const project = z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional() })

export function registerCostChannels(svc: CostService): void {
  register(IPC.cost.summary, project, ({ projectPath, episodeId }) => svc.summary({ projectPath, episodeId }))
  register(IPC.cost.dashboard, project.extend({ topN: z.number().int().positive().optional() }), (input) =>
    svc.dashboard(input)
  )
  register(
    IPC.cost.setEstimate,
    z.object({
      projectPath: z.string().min(1),
      perTask: z.number().nonnegative().optional(),
      budget: z.number().nonnegative().optional()
    }),
    (input) => svc.setEstimate(input)
  )
}
