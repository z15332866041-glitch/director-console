import { ipcMain } from 'electron'
import { z } from 'zod'
import type { ZodType } from 'zod'
import { IPC } from '@dc/contracts'
import type { Result } from '@dc/contracts'
import { runHandler } from './router'
import type { Handler } from './router'
import { log } from '../log/logger'

export function register<I, O>(
  channel: string,
  schema: ZodType<I>,
  handler: Handler<I, O>
): void {
  ipcMain.handle(channel, async (_event, raw: unknown): Promise<Result<O>> => {
    const result = await runHandler(channel, schema, handler, raw)
    if (!result.ok) log('warn', `ipc rejected: ${channel}`, { code: result.error.code })
    return result
  })
}

export function registerAppChannels(getVersion: () => string, isDev: () => boolean): void {
  register(IPC.app.version, z.undefined(), () => getVersion())
  register(IPC.app.isDev, z.undefined(), () => isDev())
}
