import { BrowserWindow, dialog } from 'electron'
import { z } from 'zod'
import { IPC, ScriptExtractionSchema, appError } from '@dc/contracts'
import { register } from './register'
import type { LlmLike, ScriptService } from '../services/scriptService'
import type { ReconcileService } from '../services/reconcileService'
import type { AsrService } from '../services/asrService'

const projectSchema = z.object({ projectPath: z.string().min(1) })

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
    z.object({ projectPath: z.string().min(1), sourcePath: z.string().min(1) }),
    ({ projectPath, sourcePath }) => svc.importScript({ projectPath, sourcePath })
  )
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
