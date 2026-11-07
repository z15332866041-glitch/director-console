import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { appError } from '@dc/contracts'
import { register } from './register'
import type { WorkflowService } from '../services/workflowService'
import type { RunningHubClient } from '@dc/adapters'

const project = z.object({ projectPath: z.string().min(1) })
const slot = z.object({
  nodeId: z.string(),
  classType: z.string(),
  fieldName: z.string(),
  mediaType: z.enum(['text', 'image', 'audio', 'duration', 'other']),
  currentValue: z.string().optional(),
  unit: z.enum(['frames', 'seconds']).optional()
})

export function registerWorkflowChannels(svc: WorkflowService, getClient?: () => RunningHubClient): void {
  register(IPC.workflow.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(
    IPC.workflow.importRemote,
    z.object({ projectPath: z.string().min(1), name: z.string().min(1), workflowId: z.string().min(1) }),
    async (input) => {
      const client = getClient!()
      if (!client.getWorkflowJson) throw appError('run', 'PROVIDER_ERROR', '当前 RunningHub 客户端不支持拉取工作流')
      const r = await client.getWorkflowJson(input.workflowId)
      if (!r.ok) throw r.error
      return svc.importProfile({ projectPath: input.projectPath, name: input.name, workflowId: input.workflowId, graphJson: r.data })
    }
  )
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
  register(
    IPC.workflow.setCapability,
    project.extend({
      id: z.string().min(1),
      capability: z.object({
        maxImages: z.number().int().nonnegative().optional(),
        maxAudioClips: z.number().int().nonnegative().optional(),
        maxAudioSeconds: z.number().nonnegative().optional()
      })
    }),
    (input) => svc.setCapability(input)
  )
}
