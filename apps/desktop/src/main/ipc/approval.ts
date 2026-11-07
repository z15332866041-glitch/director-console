import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { ApprovalService } from '../services/approvalService'

const project = z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional() })

export function registerApprovalChannels(svc: ApprovalService): void {
  register(IPC.approval.list, project, (input) => svc.list(input))
  register(IPC.approval.batchPass, project, (input) => svc.batchPass(input))
  register(
    IPC.approval.submit,
    project.extend({
      segmentNo: z.number().int().positive(),
      verdict: z.enum(['pass', 'reject']),
      note: z.string().optional()
    }),
    (input) => svc.submit(input)
  )
}
