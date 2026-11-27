import { BrowserWindow, dialog } from 'electron'
import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import { withDialogGate } from './dialogGate'
import type { ProjectService } from '../services/projectService'

const createSchema = z.object({
  name: z.string().min(1, '项目名不能为空'),
  path: z.string().min(1, '路径不能为空'),
  aspect: z.string().optional(),
  fps: z.number().int().positive().optional()
})

const pathSchema = z.object({ path: z.string().min(1) })

export function registerProjectChannels(
  svc: ProjectService,
  onOpened?: (projectPath: string) => void
): void {
  register(IPC.project.create, createSchema, (input) => {
    const r = svc.create(input)
    onOpened?.(r.project.path)
    return r
  })
  register(IPC.project.open, pathSchema, (input) => {
    const r = svc.open(input)
    onOpened?.(r.path)
    return r
  })
  register(IPC.project.close, pathSchema, (input) => svc.close(input))
  register(IPC.project.listRecent, z.undefined(), () => svc.listRecent())
  register(IPC.project.pickDirectory, z.undefined(), async () =>
    withDialogGate(async () => {
      const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
      if (win) win.focus()
      const r = win
        ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
      return r.canceled ? '' : (r.filePaths[0] ?? '')
    })
  )
}
