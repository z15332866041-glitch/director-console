import { z } from 'zod'
import { IPC, StorySettingSchema } from '@dc/contracts'
import { register } from './register'
import type { StorySettingService } from '../services/storySetting'

const projectSchema = z.object({ projectPath: z.string().min(1) })

export function registerStorySettingChannels(svc: StorySettingService): void {
  register(IPC.storySetting.get, projectSchema, ({ projectPath }) => svc.get({ projectPath }))
  register(
    IPC.storySetting.set,
    z.object({
      projectPath: z.string().min(1),
      setting: StorySettingSchema
    }),
    ({ projectPath, setting }) => svc.set({ projectPath, setting })
  )
}
