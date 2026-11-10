import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import { SELF_LEARN_TYPES } from '../services/selfLearnService'
import type { SelfLearnAnalyzer, SelfLearnService } from '../services/selfLearnService'

const project = z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional() })

const suggestionSchema = z.object({
  id: z.string().min(1),
  type: z.enum(SELF_LEARN_TYPES),
  title: z.string(),
  problem: z.string(),
  fix: z.string(),
  revisedPrompt: z.string().optional()
})

export function registerSelfLearnChannels(svc: SelfLearnService, getAnalyzer: () => SelfLearnAnalyzer): void {
  register(IPC.selfLearn.getState, project, ({ projectPath }) => svc.getState({ projectPath }))
  register(IPC.selfLearn.setEnabled, project.extend({ enabled: z.boolean() }), (input) => svc.setEnabled(input))
  register(
    IPC.selfLearn.review,
    project.extend({
      segmentNo: z.number().int().positive(),
      videoPath: z.string().min(1),
      prompt: z.string().min(1),
      durationSec: z.number().positive().optional()
    }),
    (input) => svc.review({ ...input, analyze: getAnalyzer() })
  )
  register(
    IPC.selfLearn.apply,
    project.extend({
      segmentNo: z.number().int().positive(),
      suggestions: z.array(suggestionSchema),
      selectedIds: z.array(z.string().min(1)),
      savePrompt: z.boolean()
    }),
    (input) => svc.apply(input)
  )
}
