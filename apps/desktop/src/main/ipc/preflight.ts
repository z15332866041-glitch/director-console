import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { PreflightService } from '../services/preflightService'
import type { AuditService } from '../services/auditService'

export function registerPreflightChannels(svc: PreflightService, audit?: AuditService): void {
  register(
    IPC.generation.preflight,
    z.object({
      projectPath: z.string().min(1),
      segmentFrom: z.number().int().positive().optional(),
      segmentTo: z.number().int().positive().optional(),
      profileId: z.string().optional()
    }),
    (input) => {
      const r = svc.check(input)
      audit?.record({ projectPath: input.projectPath, action: 'preflight', payload: { errors: r.errors, warnings: r.warnings } })
      return r
    }
  )
}
