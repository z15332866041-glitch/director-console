import { BrowserWindow, dialog } from 'electron'
import { z } from 'zod'
import { IPC, appError } from '@dc/contracts'
import { register } from './register'
import type { AssetKind, AssetService } from '../services/assetService'
import type { ImageGenProvider, ImageService } from '../services/imageService'

const project = z.object({ projectPath: z.string().min(1) })

export function registerAssetChannels(svc: AssetService, images: ImageService, getProvider: () => ImageGenProvider): void {
  register(IPC.asset.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(
    IPC.asset.upsert,
    project.extend({
      kind: z.enum(['character', 'scene', 'prop']),
      name: z.string().min(1),
      filePath: z.string().optional()
    }),
    async ({ projectPath, kind, name, filePath }) => {
      let file = filePath
      if (!file) {
        const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
        const options = {
          properties: ['openFile' as const],
          filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
        }
        const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
        file = r.filePaths[0]
        if (r.canceled || !file) throw appError('validate', 'VALIDATION', '未选择图片')
      }
      return svc.upsert({ projectPath, kind: kind as AssetKind, name, filePath: file })
    }
  )
  register(
    IPC.asset.bind,
    project.extend({ segmentNo: z.number().int().positive(), assetIds: z.array(z.string()) }),
    (input) => svc.bind(input)
  )
  register(IPC.asset.gap, project, ({ projectPath }) => svc.gap({ projectPath }))
  register(
    IPC.asset.manifest,
    project.extend({ segmentNo: z.number().int().positive() }),
    (input) => svc.manifest(input)
  )
  register(IPC.asset.consistency, project, ({ projectPath }) => svc.consistency({ projectPath }))
  register(
    IPC.asset.generate,
    project.extend({ prompt: z.string().min(1), segmentNo: z.number().int().positive().optional() }),
    (input) => images.generate({ ...input, provider: getProvider() })
  )
}
