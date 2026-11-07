import { z } from 'zod'
import { EpisodeStatusSchema, IPC } from '@dc/contracts'
import { register } from './register'
import type { EpisodeService } from '../services/episodeService'

const project = z.object({ projectPath: z.string().min(1) })
const id = z.string().min(1)

export const episodeListSchema = project
export const episodeCreateSchema = project.extend({
  title: z.string().optional(),
  no: z.number().int().positive().optional(),
  sourcePath: z.string().min(1).optional()
})
export const episodeRenameSchema = project.extend({ id, title: z.string().min(1) })
export const episodeRemoveSchema = project.extend({ id })
export const episodeReorderSchema = project.extend({ ids: z.array(id).min(1) })
export const episodeSetStatusSchema = project.extend({ id, status: EpisodeStatusSchema })

/** 集的增删改与排序；错误信息由 service 直接给中文可执行提示（删最后一集、集号重复等）。 */
export function registerEpisodeChannels(svc: EpisodeService): void {
  register(IPC.episode.list, episodeListSchema, ({ projectPath }) => svc.list({ projectPath }))
  register(IPC.episode.create, episodeCreateSchema, (input) => svc.create(input))
  register(IPC.episode.rename, episodeRenameSchema, (input) => svc.rename(input))
  register(IPC.episode.remove, episodeRemoveSchema, ({ projectPath, id: episodeId }) =>
    svc.remove({ projectPath, id: episodeId })
  )
  register(IPC.episode.reorder, episodeReorderSchema, (input) => svc.reorder(input))
  register(IPC.episode.setStatus, episodeSetStatusSchema, (input) => svc.setStatus(input))
}
