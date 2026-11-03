import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { CostService } from '../services/costService'

const project = z.object({ projectPath: z.string().min(1) })

export function registerCostChannels(svc: CostService): void {
  register(IPC.cost.summary, project, ({ projectPath }) => svc.summary({ projectPath }))
  register(
    IPC.cost.setEstimate,
    project.extend({ perTask: z.number().nonnegative().optional(), budget: z.number().nonnegative().optional() }),
    (input) => svc.setEstimate(input)
  )
}
