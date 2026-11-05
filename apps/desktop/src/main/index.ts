import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, Menu, dialog, net, protocol, safeStorage, session, shell } from 'electron'
import { appError } from '@dc/contracts'
import { existsSync , readFileSync } from 'node:fs'
import { join, isAbsolute, extname } from 'node:path'
import { initLogger, log } from './log/logger'
import { registerAppChannels } from './ipc/register'
import { registerProjectChannels } from './ipc/project'
import { createProjectService } from './services/projectService'
import { createSecretService } from './services/secretService'
import { registerSettingsChannels } from './ipc/settings'
import { createLlmConfigService } from './services/llmConfigService'
import { createUsageService } from './services/usageService'
import { registerUsageChannels } from './ipc/usage'
import { registerVoiceChannels } from './ipc/voice'
import { registerDiagnosticsChannels } from './ipc/diagnostics'
import { registerAgentChannels } from './ipc/agent'
import { registerCharacterChannels } from './ipc/character'
import { createCharacterService } from './services/characterService'
import { createAgentService } from './services/agentService'
import { createDiagnosticsService } from './services/diagnosticsService'
import { createVoiceService } from './services/voiceService'
import { createAudioAssignService } from './services/audioAssignService'
import { createAudioExportService } from './services/audioExportService'
import { registerReportChannels } from './ipc/report'
import { registerExportChannels } from './ipc/export'
import { createExportService } from './services/exportService'
import { createReportService } from './services/reportService'
import { registerScriptChannels } from './ipc/script'
import { createScriptService } from './services/scriptService'
import { createReconcileService } from './services/reconcileService'
import { createAsrService } from './services/asrService'
import { createStoryboardService } from './services/storyboardService'
import { registerStoryboardChannels } from './ipc/storyboard'
import { registerPromptChannels } from './ipc/prompt'
import { registerAssetChannels } from './ipc/asset'
import { registerWorkflowChannels } from './ipc/workflow'
import { registerGenerationChannels } from './ipc/generation'
import { registerBatchChannels } from './ipc/batch'
import { registerCostChannels } from './ipc/cost'
import { registerPreflightChannels } from './ipc/preflight'
import { registerAuditChannels } from './ipc/audit'
import { registerEngineChannels } from './ipc/engine'
import { registerQcChannels } from './ipc/qc'
import { registerApprovalChannels } from './ipc/approval'
import { createApprovalService } from './services/approvalService'
import { createQcService } from './services/qcService'
import { createVlmService } from './services/vlmService'
import { createOcrService } from './services/ocrService'
import { createFaceService } from './services/faceService'
import { createSidecar } from './services/sidecar'
import { createAuditService } from './services/auditService'
import { createPreflightService } from './services/preflightService'
import { createCostService } from './services/costService'
import { createBatchService } from './services/batchService'
import { registerAppFileChannels } from './ipc/app'
import { createGenerationService } from './services/generationService'
import { createRunningHubExecutor } from './services/runninghubExecutor'
import { createRunningHubClient } from '@dc/adapters'
import { createWorkflowService } from './services/workflowService'
import { createAssetService } from './services/assetService'
import { createImageService } from './services/imageService'
import { createOpenAiImage } from '@dc/adapters'
import { createPromptService } from './services/promptService'
import { createOpenAiLlm } from '@dc/adapters'

const isDev = !app.isPackaged

process.on('uncaughtException', (e) => {
  log('error', 'uncaughtException', { message: e.message, stack: e.stack })
})
process.on('unhandledRejection', (reason) => {
  log('error', 'unhandledRejection', { reason: String(reason) })
})



function applyProxy(proxy?: string): void {
  const rules = (proxy ?? '').trim()
  try {
    if (rules) void session.defaultSession.setProxy({ proxyRules: rules })
    else void session.defaultSession.setProxy({ mode: 'system' })
  } catch {
    // 代理设置失败不阻塞启动
  }
}

function installChineseMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        { label: '关闭窗口', role: 'close' },
        { type: 'separator' },
        { label: '退出导演台', role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '重新加载', role: 'reload' },
        { label: '强制重新加载', role: 'forceReload' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
        { label: '开发者工具', role: 'toggleDevTools' }
      ]
    },
    {
      label: '窗口',
      submenu: [{ label: '最小化', role: 'minimize' }, { label: '关闭', role: 'close' }]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于导演台',
          click: () => {
            void dialog.showMessageBox({
              type: 'info',
              title: '关于导演台',
              message: `导演台 ${app.getVersion()}`,
              detail: 'AI 短剧本地生产操作系统\n本地运行，密钥只保存在本机。',
              buttons: ['好']
            })
          }
        },
        {
          label: '打开数据目录',
          click: () => {
            void shell.openPath(app.getPath('userData'))
          }
        }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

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

protocol.registerSchemesAsPrivileged([
  { scheme: 'dc-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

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
    installChineseMenu()
    log('info', 'app ready', { version: app.getVersion(), isDev })
    registerAppChannels(() => app.getVersion(), () => isDev)
    const projectService = createProjectService({
      recentFile: join(app.getPath('userData'), 'recent-projects.json')
    })
    let recoveryHandler: (projectPath: string) => void = () => {}
    registerProjectChannels(projectService, (projectPath) => recoveryHandler(projectPath))

    const secretService = createSecretService({
      filePath: join(app.getPath('userData'), 'secrets.json'),
      crypto: {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
        decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64'))
      },
      probes: {
        agnes: async (key) => {
          const started = Date.now()
          try {
            const res = await net.fetch('https://apihub.agnes-ai.com/v1/models', {
              headers: { authorization: `Bearer ${key}` }
            })
            return {
              ok: res.ok,
              message: res.ok ? 'Agnes 鉴权通过' : `Agnes 鉴权失败（${res.status}）`,
              latencyMs: Date.now() - started
            }
          } catch (e) {
            return { ok: false, message: `Agnes 网络错误：${e instanceof Error ? e.message : String(e)}` }
          }
        },
        openai: async (key) => {
          const started = Date.now()
          const cfg = llmConfigService.get()
          try {
            const res = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/models`, {
              headers: {
                authorization: `Bearer ${key}`,
                ...(cfg.headers ?? {}),
                ...(cfg.baseUrl.includes('opencode.ai') ? { 'x-opencode-session': randomUUID() } : {})
              }
            })
            return {
              ok: res.ok,
              message: res.ok ? `LLM 鉴权通过（${cfg.model}）` : `LLM 鉴权失败（${res.status}）`,
              latencyMs: Date.now() - started
            }
          } catch (e) {
            return { ok: false, message: `LLM 网络错误：${e instanceof Error ? e.message : String(e)}` }
          }
        },
        runninghub: async (key) => {
          const started = Date.now()
          try {
            const res = await net.fetch('https://www.runninghub.cn/task/openapi/status', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ apiKey: key, taskId: '0' })
            })
            return {
              ok: res.status === 200 || res.status === 401 ? res.status === 200 : false,
              message:
                res.status === 200
                  ? 'RunningHub 鉴权通过'
                  : res.status === 401 || res.status === 403
                    ? 'RunningHub Key 无效'
                    : `RunningHub 返回 ${res.status}`,
              latencyMs: Date.now() - started
            }
          } catch (e) {
            return { ok: false, message: `RunningHub 网络错误：${e instanceof Error ? e.message : String(e)}` }
          }
        },
        jimeng: async () => ({ ok: false, message: '即梦暂未接入在线 API：视频在本机导入，无需 Key' }),
        seedance: async () => ({ ok: false, message: 'Seedance 暂未接入在线 API：视频在本机导入，无需 Key' })
      }
    })
    const usageService = createUsageService({ getDb: (p) => projectService.getDb(p) })
    const llmConfigHolder: { get: (() => unknown) | null } = { get: null }
    registerDiagnosticsChannels(
      createDiagnosticsService({
        getDb: (p) => projectService.getDb(p),
        pingSidecar: async () => {
          if (!sidecar) return { ok: false, message: 'sidecar 未启动' }
          try {
            const r = await sidecar.ping()
            return r.ok ? { ok: true, version: r.data.version } : { ok: false, message: r.error.message }
          } catch (e) {
            return { ok: false, message: e instanceof Error ? e.message : String(e) }
          }
        },
        listKeys: () => secretService.list(),
        templatesDir: () => {
          const candidates = [join(process.resourcesPath, 'templates'), join(app.getAppPath(), '..', '..', 'templates')]
          return candidates.find((c) => existsSync(c)) ?? candidates[1]!
        },
        logsDir: () => app.getPath('logs'),
        llmConfig: () => llmConfigHolder.get?.() ?? null,
        paths: () => ({
          ocr: [
            process.env['DC_OCR_MODEL'] ?? '',
            join(process.resourcesPath, 'models', 'ocr'),
            join(app.getAppPath(), '..', '..', '..', '.tmp', 'models', 'ocr'),
            'D:\\work\\.tmp\\models\\ocr'
          ],
          face: [
            process.env['DC_FACE_MODEL'] ?? '',
            join(process.resourcesPath, 'models', 'face'),
            join(app.getAppPath(), '..', '..', '..', '.tmp', 'models', 'face', 'buffalo_l'),
            'D:\\work\\.tmp\\models\\face\\buffalo_l'
          ],
          asrModel: [
            process.env['DC_ASR_MODEL'] ?? '',
            join(process.env['LOCALAPPDATA'] ?? '', 'director-console', 'models', 'sensevoice'),
            'D:\\work\\.tmp\\models\\sensevoice'
          ],
          ffmpeg: [process.env['DC_FFMPEG'] ?? '', join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe'), 'ffmpeg'],
          python: [process.env['DC_ASR_PYTHON'] ?? '', 'D:\\dev\\asr-runtime\\runtime\\python.exe', 'python']
        })
      })
    )
    const audioAssignService = createAudioAssignService({ getDb: (p) => projectService.getDb(p) })
    registerVoiceChannels(
      createVoiceService({ getDb: (p) => projectService.getDb(p) }),
      audioAssignService,
      createAudioExportService({ getDb: (p) => projectService.getDb(p) })
    )
    registerUsageChannels(usageService)
    registerReportChannels(createReportService({ getDb: (p) => projectService.getDb(p) }))
    registerExportChannels(createExportService({ getDb: (p) => projectService.getDb(p) }))
    let activeProjectPath = ''
    const llmConfigService = createLlmConfigService({
      filePath: join(app.getPath('userData'), 'llm-config.json'),
      crypto: {
        available: () => safeStorage.isEncryptionAvailable(),
        encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
        decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64'))
      }
    })
    llmConfigHolder.get = () => llmConfigService.get()
    registerSettingsChannels(secretService, llmConfigService, (cfg) => {
      applyProxy(cfg.proxy)
    })
    applyProxy(llmConfigService.get().proxy)

    const llmSessionId = randomUUID()
    const getLlm = (): ReturnType<typeof createOpenAiLlm> => {
      const cfg = llmConfigService.get()
      const key = secretService.get(cfg.provider)
      if (!key) {
        throw appError('auth', 'AUTH', `未配置 ${cfg.provider} Key：请到设置页填写后再抽取`)
      }
      return createOpenAiLlm({
        baseUrl: cfg.baseUrl,
        model: cfg.model,
        apiKey: key,
        fetchImpl: net.fetch as unknown as typeof fetch,
        headers: cfg.headers,
        sessionId: llmSessionId,
        onUsage: (u) => {
          if (!activeProjectPath) return
          usageService.record({
            projectPath: activeProjectPath,
            kind: 'llm',
            provider: cfg.provider,
            model: cfg.model,
            promptTokens: u.promptTokens,
            completionTokens: u.completionTokens
          })
        }
      })
    }
    const asrScript =
      [join(process.resourcesPath, 'asr', 'transcribe.py'), join(app.getAppPath(), '..', '..', 'engine', 'asr', 'transcribe.py')].find(
        (c) => existsSync(c)
      ) ?? join(app.getAppPath(), '..', '..', 'engine', 'asr', 'transcribe.py')
    const templatesDir = ((): string => {
      const candidates = [
        process.env['DC_TEMPLATES_DIR'],
        join(app.getAppPath(), 'templates', 'styles'),
        join(app.getAppPath(), '..', '..', 'templates', 'styles'),
        join(process.resourcesPath, 'templates', 'styles')
      ].filter((x): x is string => Boolean(x))
      return candidates.find((c) => existsSync(join(c, 'minimax-h3', 'meta.json'))) ?? candidates[0]!
    })()
    const scriptService = createScriptService({ getDb: (p) => projectService.getDb(p) })
    const storyboardService = createStoryboardService({ getDb: (p) => projectService.getDb(p) })
    const promptService = createPromptService({ getDb: (p) => projectService.getDb(p), templatesDir })
    registerScriptChannels(
      scriptService,
      getLlm,
      createReconcileService({ getDb: (p) => projectService.getDb(p) }),
      createAsrService({ scriptPath: asrScript })
    )
    registerStoryboardChannels(storyboardService, getLlm)

    registerPromptChannels(promptService, getLlm)
    const getImageProvider = (): ReturnType<typeof createOpenAiImage> => {
      const key = secretService.get('agnes') ?? secretService.get('openai')
      if (!key) throw appError('auth', 'AUTH', '未配置生图 Key：请到设置页填写 Agnes 或 OpenAI')
      const imageCfg = llmConfigService.get()
      return createOpenAiImage({
        baseUrl: imageCfg.imageBaseUrl ?? process.env['DC_IMAGE_BASE_URL'] ?? 'https://apihub.agnes-ai.com/v1',
        apiKey: key,
        model: imageCfg.imageModel ?? process.env['DC_IMAGE_MODEL'] ?? 'agnes-image-2.1-flash',
        fetchImpl: net.fetch as unknown as typeof fetch
      })
    }
    registerWorkflowChannels(createWorkflowService({ getDb: (p) => projectService.getDb(p) }), () => getRunningHub())
    const getRunningHub = (): ReturnType<typeof createRunningHubClient> => {
      const key = secretService.get('runninghub')
      if (!key) throw appError('auth', 'AUTH', '未配置 RunningHub Key：请到设置页填写')
      return createRunningHubClient({
        ...(process.env['DC_RUNNINGHUB_BASE'] ? { baseUrl: process.env['DC_RUNNINGHUB_BASE'] } : {}),
        apiKey: key,
        fetchImpl: net.fetch as unknown as typeof fetch
      })
    }
    registerAppFileChannels()
    const auditService = createAuditService({ getDb: (p) => projectService.getDb(p) })
    registerAuditChannels(auditService)
    let sidecar: ReturnType<typeof createSidecar> | null = null
    registerApprovalChannels(createApprovalService({ getDb: (p) => projectService.getDb(p) }))
    registerQcChannels(
      createQcService({ getDb: (p) => projectService.getDb(p) }),
      createVlmService({ getDb: (p) => projectService.getDb(p) }),
      createOcrService({
        modelDir: process.env['DC_OCR_MODEL'],
        ffmpegPath: process.env['DC_FFMPEG'],
        candidates: [
          join(process.resourcesPath, 'models', 'ocr'),
          join(app.getAppPath(), '..', '..', '..', '.tmp', 'models', 'ocr'),
          'D:\\work\\.tmp\\models\\ocr'
        ]
      }),
      createFaceService({
        modelDir: process.env['DC_FACE_MODEL'],
        candidates: [
          join(process.resourcesPath, 'models', 'face'),
          join(app.getAppPath(), '..', '..', '..', '.tmp', 'models', 'face', 'buffalo_l'),
          'D:\\work\\.tmp\\models\\face\\buffalo_l'
        ]
      }),
      () => async ({ images }: { images: string[] }) => {
        const cfg = llmConfigService.get()
        const key = secretService.get(cfg.provider)
        if (!key) throw appError('auth', 'AUTH', `未配置 ${cfg.provider} Key：请到设置页填写后再做 VLM 抽检`)
        const parts: { type: string; text?: string; image_url?: { url: string } }[] = [
          {
            type: 'text',
            text:
              '第 1 张是角色参考图，其余是待检画面。请判断每张待检画面与参考角色是否存在特征冲突（发型、脸型、五官、年龄、服装、配饰）。' +
              '只输出 JSON 数组，元素为 {"image": "文件名", "verdict": "pass"|"suspect", "reason": "简述"}，不要输出其他文字。'
          }
        ]
        for (const img of images) {
          const abs = isAbsolute(img) ? img : join(activeProjectPath || '', img)
          const ext = extname(abs).toLowerCase()
          const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
          parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${readFileSync(abs).toString('base64')}` } })
        }
        const resp = await net.fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${key}`,
            ...(cfg.headers ?? {}),
            'x-opencode-session': cfg.baseUrl.includes('opencode.ai') ? randomUUID() : undefined
          } as Record<string, string>,
          body: JSON.stringify({
            model: cfg.model,
            messages: [{ role: 'user', content: parts }],
            max_tokens: 2000,
            temperature: 0.1
          })
        })
        if (!resp.ok) {
          throw appError('run', 'PROVIDER_ERROR', `VLM 请求失败（${resp.status}）：${(await resp.text()).slice(0, 200)}`)
        }
        const body = (await resp.json()) as {
          choices?: { message?: { content?: string } }[]
          opencode?: { list_cost?: number }
        }
        const content = body.choices?.[0]?.message?.content ?? ''
        const m = content.match(/\[[\s\S]*\]/)
        if (!m) throw appError('run', 'PROVIDER_ERROR', `VLM 返回无法解析：${content.slice(0, 200)}`)
        const cost = Number(body.opencode?.list_cost ?? 0)
        if (Number.isFinite(cost) && cost > 0 && activeProjectPath) {
          usageService.record({
            projectPath: activeProjectPath,
            kind: 'llm',
            provider: cfg.provider,
            model: cfg.model,
            costAmount: cost,
            costUnit: 'USD',
            ...(images[1] ?? images[0] ? { refId: images[1] ?? images[0] } : {}),
            meta: { task: 'vlm-check' }
          })
        }
        const arr = JSON.parse(m[0]) as { image?: string; verdict?: string; reason?: string }[]
        return {
          ok: true as const,
          data: arr.map((x, i) => ({
            image: x.image ?? images[i + 1] ?? `image-${i}`,
            verdict: x.verdict === 'suspect' ? ('suspect' as const) : ('pass' as const),
            reason: x.reason ?? ''
          }))
        }
      }
    )
    registerEngineChannels(() => {
      if (!sidecar) {
        const candidates = [
          join(process.resourcesPath, 'sidecar', 'main.py'),
          join(app.getAppPath(), '..', '..', 'engine', 'sidecar', 'main.py'),
          join(app.getAppPath(), '..', '..', '..', 'engine', 'sidecar', 'main.py')
        ]
        const script = candidates.find((c) => existsSync(c)) ?? candidates[0]!
        sidecar = createSidecar({ scriptPath: script })
      }
      return sidecar
    })
    registerPreflightChannels(createPreflightService({ getDb: (p) => projectService.getDb(p) }), auditService)
    const generationService = createGenerationService({ getDb: (p) => projectService.getDb(p) })
    const assetService = createAssetService({ getDb: (p) => projectService.getDb(p) })
    const batchService = createBatchService({
      getDb: (p) => projectService.getDb(p),
      generation: generationService,
      audioRefs: (projectPath, segmentNo) => {
        try {
          return audioAssignService.allocateSegment({ projectPath, segmentNo }).clips.map((c) => c.path)
        } catch {
          return []
        }
      },
      references: (projectPath, segmentNo) => {
        try {
          return assetService
            .manifest({ projectPath, segmentNo })
            .refs.filter((r) => r.exists)
            .map((r) => r.path)
        } catch {
          return []
        }
      }
    })
    protocol.handle('dc-media', async (req) => {
      try {
        const u = new URL(req.url)
        const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '')
        if (!activeProjectPath) return new Response('no project', { status: 404 })
        const abs = join(activeProjectPath, rel)
        if (!abs.startsWith(activeProjectPath)) return new Response('forbidden', { status: 403 })
        if (!existsSync(abs)) return new Response('not found', { status: 404 })
        const ext = abs.split('.').pop()?.toLowerCase() ?? ''
        const mime =
          ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'mp4' ? 'video/mp4' : ext === 'wav' ? 'audio/wav' : ext === 'mp3' ? 'audio/mpeg' : 'application/octet-stream'
        return new Response(readFileSync(abs), { headers: { 'content-type': mime } })
      } catch (e) {
        return new Response(String(e), { status: 500 })
      }
    })
    recoveryHandler = (projectPath) => {
      activeProjectPath = projectPath
      const interrupted = generationService.recover({ projectPath })
      const reconciled = batchService.reconcile({ projectPath })
      auditService.record({
        projectPath,
        action: 'project.recover',
        payload: { interrupted: interrupted.interrupted, finishedBatches: reconciled.finished }
      })
    }
    const executorFor = (projectPath: string): ReturnType<typeof createRunningHubExecutor> =>
      createRunningHubExecutor(projectPath, {
        getDb: (p) => projectService.getDb(p),
        client: getRunningHub(),
        silencePath: [join(process.resourcesPath, 'templates', 'silence-2s.wav'), join(app.getAppPath(), '..', '..', 'templates', 'silence-2s.wav')].find(
          (c) => existsSync(c)
        ),
        onUsage: (info) => {
          usageService.record({
            projectPath: info.projectPath,
            kind: 'video',
            provider: 'runninghub',
            refId: info.taskId,
            ...(typeof info.costCoins === 'number' ? { costAmount: info.costCoins, costUnit: 'coins' } : {}),
            meta: { segmentNo: info.segmentNo, elapsedMs: info.elapsedMs }
          })
        }
      })
    registerGenerationChannels(generationService, executorFor, auditService)
    registerBatchChannels(batchService)
    registerCostChannels(createCostService({ getDb: (p) => projectService.getDb(p) }))
    const imageService = createImageService({
      getDb: (p) => projectService.getDb(p),
      onUsage: (info) => {
        usageService.record({
          projectPath: info.projectPath,
          kind: 'image',
          provider: info.provider,
          refId: info.assetId,
          meta: { references: info.references }
        })
      }
    })
    registerAssetChannels(assetService, imageService, getImageProvider)

    const characterService = createCharacterService({ getDb: (p) => projectService.getDb(p) })
    registerCharacterChannels(characterService)
    registerAgentChannels(
      createAgentService({
        getDb: (p) => projectService.getDb(p),
        script: scriptService,
        storyboard: storyboardService,
        prompt: promptService,
        llmFor: () => getLlm(),
        image: {
          generate: (input) => imageService.generate({ ...input, provider: getImageProvider() })
        },
        videoRun: async (projectPath, args) => {
          batchService.create({ projectPath, segmentFrom: args.segmentFrom, segmentTo: args.segmentTo })
          const r = await generationService.runQueue({ projectPath, executor: executorFor(projectPath) })
          return { processed: r.processed, failed: r.failed }
        }
      }),
      () => getLlm()
    )

    createWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
