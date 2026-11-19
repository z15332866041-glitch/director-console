import { shell } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { z } from 'zod'
import { IPC, appError } from '@dc/contracts'
import { register } from './register'

const schema = z.object({ projectPath: z.string().min(1), relPath: z.string().min(1) })

export function registerAppFileChannels(): void {
  register(IPC.generation.openPath, schema, async ({ projectPath, relPath }) => {
    const root = resolve(projectPath)
    const target = resolve(root, relPath)
    if (target !== root && !target.startsWith(root + sep)) {
      throw appError('validate', 'VALIDATION', '只能打开项目内的文件')
    }
    if (!existsSync(target)) throw appError('validate', 'NOT_FOUND', '文件不存在')
    const err = await shell.openPath(target)
    if (err) throw appError('run', 'UNEXPECTED', err)
  })
  // 在资源管理器里定位文件；传目录则直接打开该目录（生产/审核页的「打开文件夹」）
  register(IPC.app.revealPath, schema, async ({ projectPath, relPath }) => {
    const root = resolve(projectPath)
    const target = resolve(root, relPath)
    if (target !== root && !target.startsWith(root + sep)) {
      throw appError('validate', 'VALIDATION', '只能打开项目内的文件')
    }
    if (!existsSync(target)) throw appError('validate', 'NOT_FOUND', '文件或目录不存在')
    if (statSync(target).isDirectory()) {
      const err = await shell.openPath(target)
      if (err) throw appError('run', 'UNEXPECTED', err)
      return
    }
    shell.showItemInFolder(target)
  })
  register(IPC.app.openExternal, z.object({ url: z.string().url() }), async ({ url }) => {
    await shell.openExternal(url)
  })
}
