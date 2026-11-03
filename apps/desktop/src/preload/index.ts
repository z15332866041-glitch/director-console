import { contextBridge, ipcRenderer } from 'electron'

const api = {
  app: {
    getVersion: (): Promise<string> => ipcRenderer.invoke('dc:app:version') as Promise<string>,
    isDev: (): Promise<boolean> => ipcRenderer.invoke('dc:app:isDev') as Promise<boolean>
  }
}

contextBridge.exposeInMainWorld('dc', Object.freeze(api))
