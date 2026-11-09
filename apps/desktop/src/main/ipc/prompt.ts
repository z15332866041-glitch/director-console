import { z } from 'zod'
import { IPC, PromptLevelSchema, SegmentGenreSchema } from '@dc/contracts'
import { register } from './register'
import type { PromptService } from '../services/promptService'
import type { LlmLike } from '../services/scriptService'

const project = z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional() })

const feedbackSchema = project.extend({
  no: z.number().int().positive(),
  issue: z.string(),
  desired: z.string().optional(),
  shotNo: z.number().int().positive().nullable().optional(),
  atSec: z.number().nonnegative().nullable().optional()
})

export function registerPromptChannels(svc: PromptService, getLlm: (episodeId?: string) => LlmLike): void {
  register(IPC.prompt.styles, z.undefined(), () => svc.listStyles())
  register(
    IPC.prompt.render,
    project.extend({
      styleId: z.string().min(1),
      no: z.number().int().positive().optional()
    }),
    (input) => svc.renderWithLlm(input, () => getLlm(input.episodeId))
  )
  register(IPC.prompt.list, project, (input) => svc.list(input))
  register(
    IPC.prompt.save,
    project.extend({ no: z.number().int().positive(), text: z.string().min(1) }),
    (input) => svc.save(input)
  )
  register(
    IPC.prompt.deleteRev,
    project.extend({ no: z.number().int().positive(), rev: z.number().int().positive() }),
    (input) => svc.deleteRev(input)
  )
  register(IPC.prompt.consistency, project, (input) => svc.consistency(input))
  register(IPC.prompt.exportDraft, project, (input) => svc.exportDraft(input))
  register(
    IPC.prompt.diff,
    project.extend({ no: z.number().int().positive() }),
    (input) => svc.diff(input)
  )
  register(
    IPC.prompt.chatEdit,
    project.extend({ no: z.number().int().positive(), instruction: z.string().min(1) }),
    (input) => svc.rewrite({ ...input, llm: getLlm(input.episodeId) })
  )

  register(
    IPC.prompt.setLevel,
    project.extend({
      level: PromptLevelSchema.nullable(),
      no: z.number().int().positive().optional()
    }),
    (input) => svc.setLevel(input)
  )
  register(
    IPC.prompt.setGenre,
    project.extend({ no: z.number().int().positive(), genre: SegmentGenreSchema }),
    (input) => svc.setGenre(input)
  )
  register(IPC.prompt.aiRerunPreview, feedbackSchema, (input) =>
    svc.aiRerunPreview({ ...input, llm: getLlm(input.episodeId) })
  )
  register(
    IPC.prompt.commitRerun,
    feedbackSchema.extend({
      accepted: z.boolean(),
      text: z.string().optional(),
      baseRev: z.number().int().positive().optional()
    }),
    (input) => svc.commitRerun(input)
  )
  register(
    IPC.prompt.recordRerun,
    feedbackSchema.extend({
      accepted: z.boolean(),
      promptBefore: z.string().min(1),
      promptAfter: z.string().min(1)
    }),
    (input) => svc.recordRerun(input)
  )
  register(
    IPC.prompt.feedbackList,
    project.extend({ limit: z.number().int().positive().max(500).optional() }),
    (input) => svc.listFeedback(input)
  )
}
