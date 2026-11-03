import { app, BrowserWindow, safeStorage } from 'electron'
import { join } from 'node:path'
import { initLogger, log } from './log/logger'
import { registerAppChannels } from './ipc/register'
import { registerProjectChannels } from './ipc/project'
import { createProjectService } from './services/projectService'
import { createSecretService } from './services/secretService'
import { registerSettingsChannels } from './ipc/settings'
import { registerScriptChannels } from './ipc/script'
import { createScriptService } from './services/scriptService'

const isDev = !app.isPackaged

process.on('uncaughtException', (e) => {
  log('error', 'uncaughtException', { message: e.message, stack: e.stack })
})
process.on('unhandledRejection', (reason) => {
  log('error', 'unhandledRejection', { reason: String(reason) })
})

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    show: false,
    title: '导演台',
    backgroundColor: '#111417',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())

  if (isDev && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  void app.whenReady().then(() => {
    initLogger()
    log('info', 'app ready', { version: app.getVersion(), isDev })
    registerAppChannels(() => app.getVersion(), () => isDev)
    const projectService = createProjectService({
      recentFile: join(app.getPath('userData'), 'recent-projects.json')
    })
    registerProjectChannels(projectService)

    const secretService = createSecretService({
      filePath: join(app.getPath('userData'), 'secrets.json'),
      crypto: {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
        decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64'))
      }
    })
    registerSettingsChannels(secretService)

    registerScriptChannels(createScriptService({ getDb: (p) => projectService.getDb(p) }))

    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
