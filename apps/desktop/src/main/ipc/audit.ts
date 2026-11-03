import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { AuditService } from '../services/auditService'

export function registerAuditChannels(svc: AuditService): void {
  register(
    IPC.audit.list,
    z.object({ projectPath: z.string().min(1), action: z.string().optional(), limit: z.number().int().positive().optional() }),
    (input) => svc.list(input)
  )
}
