import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { PreflightService } from '../services/preflightService'

export function registerPreflightChannels(svc: PreflightService): void {
  register(
    IPC.generation.preflight,
    z.object({
      projectPath: z.string().min(1),
      segmentFrom: z.number().int().positive().optional(),
      segmentTo: z.number().int().positive().optional(),
      profileId: z.string().optional()
    }),
    (input) => svc.check(input)
  )
}
