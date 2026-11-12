import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { LlmLike } from '../services/scriptService'
import type { StoryboardFrameService } from '../services/storyboardFrameService'

const project = z.object({ projectPath: z.string().min(1) })
const shot = project.extend({ shotId: z.string().min(1) })

export function registerStoryboardFrameChannels(
  svc: StoryboardFrameService,
  getLlm: (episodeId?: string) => LlmLike
): void {
  register(IPC.storyboardFrame.get, shot, ({ projectPath, shotId }) => svc.get({ projectPath, shotId }))
  register(
    IPC.storyboardFrame.setEnabled,
    shot.extend({ enabled: z.boolean() }),
    ({ projectPath, shotId, enabled }) => svc.setEnabled({ projectPath, shotId, enabled })
  )
  register(IPC.storyboardFrame.savePrompt, shot.extend({ prompt: z.string() }), ({ projectPath, shotId, prompt }) =>
    svc.savePrompt({ projectPath, shotId, prompt })
  )
  register(
    IPC.storyboardFrame.setRefs,
    shot.extend({ assetIds: z.array(z.string().min(1)).max(64) }),
    ({ projectPath, shotId, assetIds }) => svc.setRefs({ projectPath, shotId, assetIds })
  )
  register(
    IPC.storyboardFrame.draftPrompt,
    shot.extend({ idea: z.string() }),
    ({ projectPath, shotId, idea }) => svc.draftPrompt({ projectPath, shotId, idea, llm: getLlm() })
  )
  register(
    IPC.storyboardFrame.generate,
    shot.extend({ count: z.number().int().min(1).max(5) }),
    ({ projectPath, shotId, count }) => svc.generate({ projectPath, shotId, count })
  )
  register(IPC.storyboardFrame.pick, shot.extend({ path: z.string().min(1) }), ({ projectPath, shotId, path }) =>
    svc.pick({ projectPath, shotId, path })
  )
  register(IPC.storyboardFrame.apply, shot, ({ projectPath, shotId }) => svc.apply({ projectPath, shotId }))
  register(
    IPC.storyboardFrame.listEnabled,
    project.extend({ episodeId: z.string().min(1).optional() }),
    ({ projectPath, episodeId }) => svc.listEnabled({ projectPath, episodeId })
  )
}
