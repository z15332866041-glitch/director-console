import { z } from 'zod'
import { EpisodeDurationPresetSchema, IPC, ShotDraftSchema } from '@dc/contracts'
import { register } from './register'
import type { LlmLike } from '../services/scriptService'
import type { StoryboardService } from '../services/storyboardService'

const episodeId = z.string().min(1).optional()

const schema = z.object({
  projectPath: z.string().min(1),
  mode: z.enum(['all', 'batch']),
  sceneFrom: z.number().int().positive().optional(),
  sceneTo: z.number().int().positive().optional(),
  /** 短剧单集目标时长档位：60s / 120_180s / unlimited */
  durationPreset: EpisodeDurationPresetSchema.optional(),
  /** 不传 = 默认集（第 1 集）；多集之后分镜必须按集生成 */
  episodeId
})

const saveSchema = z.object({
  projectPath: z.string().min(1),
  shots: z.array(ShotDraftSchema).min(1),
  episodeId
})

export function registerStoryboardChannels(svc: StoryboardService, getLlm: (episodeId?: string) => LlmLike): void {
  register(IPC.storyboard.generate, schema, (input) => svc.generate({ ...input, llm: getLlm(input.episodeId) }))
  register(IPC.storyboard.get, z.object({ projectPath: z.string().min(1), episodeId }), ({ projectPath, episodeId }) =>
    svc.get({ projectPath, episodeId })
  )
  register(IPC.storyboard.save, saveSchema, ({ projectPath, shots, episodeId }) => svc.save({ projectPath, shots, episodeId }))
  register(
    IPC.storyboard.validate,
    z.object({ projectPath: z.string().min(1), episodeId }),
    ({ projectPath, episodeId }) => svc.validate({ projectPath, episodeId })
  )
  register(
    IPC.storyboard.lock,
    z.object({ projectPath: z.string().min(1), episodeId }),
    ({ projectPath, episodeId }) => svc.lock({ projectPath, episodeId })
  )
}
