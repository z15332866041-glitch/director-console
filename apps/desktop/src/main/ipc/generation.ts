import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { GenerationExecutor, GenerationService } from '../services/generationService'
import type { AuditService } from '../services/auditService'

const project = z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional() })

export function registerGenerationChannels(
  svc: GenerationService,
  getExecutor: (projectPath: string) => GenerationExecutor,
  audit?: AuditService
): void {
  register(IPC.generation.list, project, ({ projectPath, episodeId }) => svc.list({ projectPath, episodeId }))
  // 重跑前先问一句：本段提示词相对「上一版成片用的那份」改过没有
  register(
    IPC.generation.promptDrift,
    project.extend({ segmentNo: z.number().int().positive() }),
    ({ projectPath, episodeId, segmentNo }) => svc.promptDrift({ projectPath, ...(episodeId ? { episodeId } : {}), segmentNo })
  )
  register(
    IPC.generation.start,
    project.extend({
      segmentNo: z.number().int().positive(),
      prompt: z.string().min(1),
      profileId: z.string().optional()
    }),
    (input) => {
      const task = svc.enqueue(input)
      audit?.record({ projectPath: input.projectPath, action: 'generation.start', target: `segment:${input.segmentNo}`, payload: { version: task.version } })
      return task
    }
  )
  // 分镜图单镜头生成：参考图 = 已确认分镜图 → 手选资产，产物落到 生成/第NN集/分镜/
  register(
    IPC.generation.startShot,
    project.extend({
      shotId: z.string().min(1),
      prompt: z.string().min(1).optional(),
      profileId: z.string().optional()
    }),
    (input) => {
      const task = svc.startShot(input)
      audit?.record({
        projectPath: input.projectPath,
        action: 'generation.startShot',
        target: `shot:${input.shotId}`,
        payload: { version: task.version }
      })
      return task
    }
  )
  register(IPC.generation.cancel, project.extend({ id: z.string().min(1) }), async (input) => {
      svc.cancel(input)
      // 等当前运行中的执行器完成中断清理（含向 RunningHub 发 /task/openapi/cancel），避免立刻重跑与旧任务撞车
      await svc.waitForCancel?.(input.id, 5000)
      audit?.record({ projectPath: input.projectPath, action: 'generation.cancel', target: input.id })
    })
  register(IPC.generation.retry, project.extend({ id: z.string().min(1) }), (input) => {
      svc.retry(input)
      audit?.record({ projectPath: input.projectPath, action: 'generation.retry', target: input.id })
    })
  register(IPC.generation.versions, project.extend({ segmentNo: z.number().int().positive() }), (input) =>
    svc.versions(input)
  )
  register(IPC.generation.recover, project, ({ projectPath }) => {
    const r = svc.recover({ projectPath })
    audit?.record({ projectPath, action: 'generation.recover', payload: r })
    return r
  })
  register(IPC.generation.rerun, project.extend({ id: z.string().min(1) }), (input) => {
      const task = svc.rerun(input)
      audit?.record({ projectPath: input.projectPath, action: 'generation.rerun', target: input.id, payload: { version: task.version } })
      return task
    })
  // 同一个项目同时只跑一轮队列：前端每点一次「生成/重试」都会调一次 run，
  // 两轮并行会同时向 RunningHub 提交两个任务，平台直接用 550 拒掉第二个（body 为空），
  // 而且两轮循环会抢同一个任务。后到的一轮排在前一轮后面，等它跑完再取队列。
  const runInflight = new Map<string, Promise<unknown>>()
  register(IPC.generation.run, project, ({ projectPath, episodeId }) => {
    const prev = runInflight.get(projectPath) ?? Promise.resolve()
    const next = prev
      .catch(() => undefined)
      .then(() =>
        svc
          .runQueue({
            projectPath,
            ...(episodeId ? { episodeId } : {}),
            executor: getExecutor(projectPath),
            onRetry: (info) =>
              audit?.record({ projectPath, action: 'generation.retryAttempt', target: info.taskId, payload: info })
          })
          .then((r) => {
            audit?.record({ projectPath, action: 'generation.run', payload: r })
            return r
          })
      )
    runInflight.set(projectPath, next)
    void next
      .catch(() => undefined)
      .finally(() => {
        if (runInflight.get(projectPath) === next) runInflight.delete(projectPath)
      })
    return next
  })
}
