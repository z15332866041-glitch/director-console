import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@dc/contracts'

type DcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { stage: string; code: string; message: string; hints?: string[]; retryable: boolean } }

async function invoke<T>(channel: string, ...args: unknown[]): Promise<DcResult<T>> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as DcResult<T>
  } catch (e) {
    return {
      ok: false,
      error: {
        stage: 'local',
        code: 'NOT_FOUND',
        message: e instanceof Error ? e.message : String(e),
        retryable: false
      }
    }
  }
}

const api = {
  app: {
    getVersion: (): Promise<DcResult<string>> => invoke(IPC.app.version),
    isDev: (): Promise<DcResult<boolean>> => invoke(IPC.app.isDev)
  }
}

contextBridge.exposeInMainWorld('dc', Object.freeze(api))
