import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { ProjectService } from '../services/projectService'

const createSchema = z.object({
  name: z.string().min(1, '项目名不能为空'),
  path: z.string().min(1, '路径不能为空'),
  aspect: z.string().optional(),
  fps: z.number().int().positive().optional()
})

const pathSchema = z.object({ path: z.string().min(1) })

export function registerProjectChannels(svc: ProjectService): void {
  register(IPC.project.create, createSchema, (input) => svc.create(input))
  register(IPC.project.open, pathSchema, (input) => svc.open(input))
  register(IPC.project.close, pathSchema, (input) => svc.close(input))
  register(IPC.project.listRecent, z.undefined(), () => svc.listRecent())
}
