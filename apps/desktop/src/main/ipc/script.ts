import { app, BrowserWindow, dialog } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  EpisodeDurationPresetSchema,
  EpisodeImportItemSchema,
  IPC,
  ScriptExtractionSchema,
  ScriptPaceModeSchema,
  appError
} from '@dc/contracts'
import { register } from './register'
import { withDialogGate } from './dialogGate'
import type { LlmLike, ScriptService } from '../services/scriptService'
import type { ReconcileService } from '../services/reconcileService'
import type { AsrService } from '../services/asrService'

const projectSchema = z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional() })

/** 导入确认落库：前端把预览里每集正文原样送回，按集号幂等写入。 */
const episodesConfirmSchema = projectSchema.extend({
  episodes: z.array(EpisodeImportItemSchema).min(1).max(200),
  sourcePath: z.string().min(1).optional(),
  encoding: z.string().min(1).optional()
})

const DEMO_TEMPLATE_NAME = '测试剧本-导演台.md'

/** 内置测试剧本：打包后在 resources/templates，开发态回落到仓库根 templates */
function findDemoTemplate(): string | null {
  const candidates = [
    join(process.resourcesPath, 'templates', DEMO_TEMPLATE_NAME),
    join(app.getAppPath(), '..', '..', 'templates', DEMO_TEMPLATE_NAME),
    join(app.getAppPath(), 'templates', DEMO_TEMPLATE_NAME)
  ]
  return candidates.find((c) => existsSync(c)) ?? null
}

export function registerScriptChannels(
  svc: ScriptService,
  /** 传 episodeId = 本次 LLM 用量记到该集；不传 = 无集上下文 */
  getLlm: (episodeId?: string) => LlmLike,
  rec?: ReconcileService,
  asr?: AsrService
): void {
  register(IPC.script.import, projectSchema, async ({ projectPath, episodeId }) => {
    const options = {
      properties: ['openFile' as const],
      filters: [{ name: '剧本', extensions: ['txt', 'md', 'markdown', 'docx', 'pdf'] }]
    }
    const r = await withDialogGate(async () => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      if (win) win.focus()
      return win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    })
    const filePath = r.filePaths[0]
    if (r.canceled || !filePath) throw appError('validate', 'VALIDATION', '未选择文件')
    return svc.importScript({ projectPath, sourcePath: filePath, episodeId })
  })
  register(
    IPC.script.importPath,
    z.object({
      projectPath: z.string().min(1),
      sourcePath: z.string().min(1),
      confirm: z.boolean().optional(),
      episodeId: z.string().min(1).optional()
    }),
    ({ projectPath, sourcePath, confirm, episodeId }) => svc.importScript({ projectPath, sourcePath, confirm, episodeId })
  )
  register(IPC.script.importEpisodesConfirm, episodesConfirmSchema, (input) => svc.importEpisodesConfirm(input))
  register(
    IPC.script.autoSplit,
    projectSchema.extend({ durationPreset: EpisodeDurationPresetSchema.optional() }),
    ({ projectPath, episodeId, durationPreset }) =>
      svc.autoSplitEpisodes({ projectPath, episodeId, durationPreset, llm: getLlm(episodeId) })
  )
  register(IPC.script.seedDemo, projectSchema, ({ projectPath, episodeId }) => {
    const template = findDemoTemplate()
    if (!template) throw appError('validate', 'NOT_FOUND', '模板缺失：templates/测试剧本-导演台.md')
    mkdirSync(join(projectPath, '剧本'), { recursive: true })
    const target = join(projectPath, '剧本', DEMO_TEMPLATE_NAME)
    writeFileSync(target, readFileSync(template))
    return svc.importScript({ projectPath, sourcePath: target, episodeId })
  })
  register(IPC.script.get, projectSchema, ({ projectPath, episodeId }) => svc.get({ projectPath, episodeId }))
  register(
    IPC.script.reconcile,
    z.object({ projectPath: z.string().min(1), transcript: z.string().min(1) }),
    (input) => rec!.run(input)
  )
  register(
    IPC.script.transcribe,
    z.object({ projectPath: z.string().min(1), mediaPath: z.string().min(1) }),
    ({ mediaPath }) => asr!.transcribe({ mediaPath })
  )
  register(
    IPC.script.extract,
    projectSchema.extend({
      paceMode: ScriptPaceModeSchema.optional(),
      durationPreset: EpisodeDurationPresetSchema.optional()
    }),
    ({ projectPath, episodeId, paceMode, durationPreset }) =>
      svc.extract({ projectPath, episodeId, paceMode, durationPreset, llm: getLlm(episodeId) })
  )
  register(
    IPC.script.saveExtraction,
    z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional(), extraction: ScriptExtractionSchema }),
    ({ projectPath, episodeId, extraction }) =>
      svc.saveExtraction({ projectPath, episodeId, extraction: ScriptExtractionSchema.parse(extraction) })
  )
}
