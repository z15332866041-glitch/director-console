import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { ApprovalService } from '../services/approvalService'

const project = z.object({ projectPath: z.string().min(1) })

export function registerApprovalChannels(svc: ApprovalService): void {
  register(IPC.approval.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(IPC.approval.batchPass, project, ({ projectPath }) => svc.batchPass({ projectPath }))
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
