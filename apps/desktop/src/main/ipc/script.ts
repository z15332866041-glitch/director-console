import { app, BrowserWindow, dialog } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { IPC, ScriptExtractionSchema, appError } from '@dc/contracts'
import { register } from './register'
import type { LlmLike, ScriptService } from '../services/scriptService'
import type { ReconcileService } from '../services/reconcileService'
import type { AsrService } from '../services/asrService'

const projectSchema = z.object({ projectPath: z.string().min(1) })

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
  getLlm: () => LlmLike,
  rec?: ReconcileService,
  asr?: AsrService
): void {
  register(IPC.script.import, projectSchema, async ({ projectPath }) => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const options = {
      properties: ['openFile' as const],
      filters: [{ name: '剧本', extensions: ['txt', 'md', 'markdown', 'docx', 'pdf'] }]
    }
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    const filePath = r.filePaths[0]
    if (r.canceled || !filePath) throw appError('validate', 'VALIDATION', '未选择文件')
    return svc.importScript({ projectPath, sourcePath: filePath })
  })
  register(
    IPC.script.importPath,
    z.object({ projectPath: z.string().min(1), sourcePath: z.string().min(1), confirm: z.boolean().optional() }),
    ({ projectPath, sourcePath, confirm }) => svc.importScript({ projectPath, sourcePath, confirm })
  )
  register(IPC.script.seedDemo, projectSchema, ({ projectPath }) => {
    const template = findDemoTemplate()
    if (!template) throw appError('validate', 'NOT_FOUND', '模板缺失：templates/测试剧本-导演台.md')
    mkdirSync(join(projectPath, '剧本'), { recursive: true })
    const target = join(projectPath, '剧本', DEMO_TEMPLATE_NAME)
    writeFileSync(target, readFileSync(template))
    return svc.importScript({ projectPath, sourcePath: target })
  })
  register(IPC.script.get, projectSchema, ({ projectPath }) => svc.get({ projectPath }))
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
  register(IPC.script.extract, projectSchema, ({ projectPath }) => svc.extract({ projectPath, llm: getLlm() }))
  register(
    IPC.script.saveExtraction,
    z.object({ projectPath: z.string().min(1), extraction: ScriptExtractionSchema }),
    ({ projectPath, extraction }) => svc.saveExtraction({ projectPath, extraction: ScriptExtractionSchema.parse(extraction) })
  )
}
