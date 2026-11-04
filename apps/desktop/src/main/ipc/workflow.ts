import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { WorkflowService } from '../services/workflowService'

const project = z.object({ projectPath: z.string().min(1) })
const slot = z.object({
  nodeId: z.string(),
  classType: z.string(),
  fieldName: z.string(),
  mediaType: z.enum(['text', 'image', 'audio', 'other']),
  currentValue: z.string().optional()
})

export function registerWorkflowChannels(svc: WorkflowService): void {
  register(IPC.workflow.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(
    IPC.workflow.importPath,
    z.object({
      projectPath: z.string().min(1),
      name: z.string().min(1),
      workflowId: z.string().min(1),
      filePath: z.string().min(1)
    }),
    (input) => svc.importPath(input)
  )
  register(
    IPC.workflow.import,
    project.extend({ name: z.string().min(1), workflowId: z.string().min(1), graphJson: z.string().min(2) }),
    (input) => svc.importProfile(input)
  )
  register(
    IPC.workflow.update,
    project.extend({ id: z.string().min(1), slots: z.array(slot) }),
    (input) => svc.updateMapping(input)
  )
}
