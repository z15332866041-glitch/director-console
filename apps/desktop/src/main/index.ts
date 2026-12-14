import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, Menu, dialog, net, protocol, safeStorage, session, shell } from 'electron'
import { appError } from '@dc/contracts'
import { existsSync , readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { join, isAbsolute, extname, resolve, sep } from 'node:path'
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
import { createVoiceDesignService } from './services/voiceDesignService'
import { createAudioAssignService } from './services/audioAssignService'
import { createAudioExportService } from './services/audioExportService'
import { registerReportChannels } from './ipc/report'
import { registerExportChannels } from './ipc/export'
import { createExportService } from './services/exportService'
import { createReportService } from './services/reportService'
import { registerScriptChannels } from './ipc/script'
import { createScriptService } from './services/scriptService'
import { registerEpisodeChannels } from './ipc/episode'
import { createEpisodeService } from './services/episodeService'
import { registerStorySettingChannels } from './ipc/storySetting'
import { createStorySettingService } from './services/storySetting'
import { createReconcileService } from './services/reconcileService'
import { createAsrService } from './services/asrService'
import { createStoryboardService } from './services/storyboardService'
import { registerStoryboardChannels } from './ipc/storyboard'
import { createStoryboardFrameService } from './services/storyboardFrameService'
import { registerStoryboardFrameChannels } from './ipc/storyboardFrame'
import { registerPromptChannels } from './ipc/prompt'
import { registerSelfLearnChannels } from './ipc/selfLearn'
import { createSelfLearnService } from './services/selfLearnService'
import type { SelfLearnAnalyzer } from './services/selfLearnService'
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
import {
  audioKeyProviders,
  createAudioProvider,
  createImageProvider,
  createOpenAiLlm,
  createVideoProvider,
  findAudioProvider,
  findImageProvider,
  findVideoProvider,
  imageKeyProviders,
  keyProviderLabel,
  videoKeyProviders
} from '@dc/adapters'
import { createProviderProbes } from './services/providerProbes'
import { createWorkflowService } from './services/workflowService'
import { createWorkflowProfileLibrary } from './services/workflowProfileLibrary'
import { createAssetService } from './services/assetService'
import { createAssetImageGenerationService } from './services/assetImageGeneration'
import { createAssetPhaseService } from './services/assetPhaseService'
import { createSceneViewsService } from './services/assetSceneViews'
import { createImageService } from './services/imageService'
import { createCharacterViewService } from './services/characterViewService'
import { createPromptService } from './services/promptService'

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
    // 用户级默认工作流档案库：同一用户导入一次，之后新建项目自动带上
    const workflowLibrary = createWorkflowProfileLibrary({
      filePath: join(app.getPath('userData'), 'workflow-profiles.json')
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
      probes: createProviderProbes({
        getConfig: () => llmConfigService.get(),
        fetchImpl: net.fetch as unknown as typeof fetch
      })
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
    const voiceService = createVoiceService({ getDb: (p) => projectService.getDb(p) })
    const audioExportService = createAudioExportService({ getDb: (p) => projectService.getDb(p) })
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

    // 音色设计：只生成试听参考音，永不调合成（t2a_v2）
    const getAudioProvider = (): ReturnType<typeof createAudioProvider> => {
      const cfg = llmConfigService.get()
      const entry = findAudioProvider(cfg.audioProvider)
      const keyProviders = audioKeyProviders(entry)
      let apiKey: string | null = null
      for (const provider of keyProviders) {
        const candidate = secretService.get(provider)
        if (candidate) {
          apiKey = candidate
          break
        }
      }
      if (!apiKey) {
        throw appError(
          'auth',
          'AUTH',
          `未配置音色设计 Key：请到设置页填写 ${keyProviders.map((provider) => keyProviderLabel(provider)).join(' 或 ')}`
        )
      }
      return createAudioProvider(entry, {
        baseUrl: cfg.audioBaseUrl,
        apiKey,
        fetchImpl: net.fetch as unknown as typeof fetch
      })
    }
    const voiceDesignService = createVoiceDesignService({
      getDb: (p) => projectService.getDb(p),
      voice: voiceService,
      getAudio: getAudioProvider,
      minIntervalMs: 6000,
      onUsage: (info) => {
        usageService.record({
          projectPath: info.projectPath,
          kind: 'voice',
          ...(info.episodeId ? { episodeId: info.episodeId } : {}),
          provider: 'minimax',
          meta: { characterId: info.characterId, count: info.count }
        })
      }
    })
    registerVoiceChannels(voiceService, audioAssignService, audioExportService, voiceDesignService)

    const llmSessionId = randomUUID()
    /**
     * 每次调用都新建适配器：episodeId 属于「这次调用」的上下文，不能挂到全局回调上。
     * 不传 = 无集上下文（助手对话等），用量台账留空，按全项目口径统计。
     */
    const getLlm = (episodeId?: string): ReturnType<typeof createOpenAiLlm> => {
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
            ...(episodeId ? { episodeId } : {}),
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
    const promptService = createPromptService({
      getDb: (p) => projectService.getDb(p),
      templatesDir,
      // 按 manifest 顺序（场景→角色→道具）给提示词提供参考图；assetService 在下方创建，闭包内调用时已就绪
      referencesFor: (input) => {
        try {
          const manifest = assetService.manifest({
            projectPath: input.projectPath,
            segmentNo: input.segmentNo,
            ...(input.episodeId ? { episodeId: input.episodeId } : {})
          })
          const assets = assetService.list({ projectPath: input.projectPath })
          const byPath = new Map<string, { kind: string; features: Record<string, unknown> }>()
          for (const asset of assets) {
            for (const image of asset.images) byPath.set(image.path, { kind: asset.kind, features: asset.features })
          }
          return manifest.refs
            .filter((ref) => ref.exists)
            .map((ref) => {
              const hit = byPath.get(ref.path)
              return {
                order: ref.order,
                kind: hit?.kind ?? 'other',
                name: ref.name,
                features: hit?.features ?? {}
              }
            })
        } catch {
          return []
        }
      },
      audioRefsFor: (input) => {
        try {
          return audioAssignService
            .allocateSegment({
              projectPath: input.projectPath,
              segmentNo: input.segmentNo,
              ...(input.episodeId ? { episodeId: input.episodeId } : {})
            })
            .clips.map((clip) => ({ characterName: clip.character }))
        } catch {
          return []
        }
      }
    })
    registerEpisodeChannels(createEpisodeService({ getDb: (p) => projectService.getDb(p) }))
    registerScriptChannels(
      scriptService,
      getLlm,
      createReconcileService({ getDb: (p) => projectService.getDb(p) }),
      createAsrService({ scriptPath: asrScript })
    )
    registerStoryboardChannels(storyboardService, getLlm)

    registerPromptChannels(promptService, getLlm)
    const getImageProvider = (): ReturnType<typeof createImageProvider> => {
      const cfg = llmConfigService.get()
      const entry = findImageProvider(cfg.imageProvider)
      const keyProviders = imageKeyProviders(entry, cfg.imageKeyProvider)
      const keyProvider = keyProviders.find((provider) => secretService.get(provider))
      const apiKey = keyProvider ? secretService.get(keyProvider) : null
      if (!keyProvider || !apiKey) {
        throw appError(
          'auth',
          'AUTH',
          `未配置生图 Key：请到设置页填写 ${keyProviders.map((provider) => keyProviderLabel(provider)).join(' 或 ')}`
        )
      }
      return createImageProvider(entry, {
        baseUrl: cfg.imageBaseUrl,
        model: cfg.imageModel,
        apiKey,
        headers: cfg.imageHeaders,
        fetchImpl: net.fetch as unknown as typeof fetch
      })
    }
    registerWorkflowChannels(
      createWorkflowService({
        getDb: (p) => projectService.getDb(p),
        // 导入成功即写进用户级库：之后新建的项目打开就自动带这条档案
        onProfileImported: (profile) => workflowLibrary.save(profile)
      }),
      () => getRunningHub()
    )
    const getRunningHub = (): ReturnType<typeof createVideoProvider> => {
      const cfg = llmConfigService.get()
      const entry = findVideoProvider(cfg.videoProvider)
      const keyProviders = videoKeyProviders(entry, cfg.videoKeyProvider)
      const keyProvider = keyProviders.find((provider) => secretService.get(provider))
      const apiKey = keyProvider ? secretService.get(keyProvider) : null
      if (!keyProvider || !apiKey) throw appError('auth', 'AUTH', `未配置${entry.label} Key：请到设置页填写`)
      return createVideoProvider(entry, {
        baseUrl: cfg.videoBaseUrl,
        apiKey,
        headers: cfg.videoHeaders,
        fetchImpl: net.fetch as unknown as typeof fetch,
        // 逐字记录上游原始响应：失败时不再只剩「任务失败」，taskId/code/msg/failedReason 都留痕。
        // 只保留排障必需字段，丢掉带签名的下载/WS URL，避免日志里泄露临时凭证。
        onRaw: (evt) => {
          const body = evt.body
          let safe: unknown = body
          if (body && typeof body === 'object' && !Array.isArray(body)) {
            const b = body as Record<string, unknown>
            safe = {
              code: b['code'] ?? b['errorCode'] ?? null,
              msg: b['msg'] ?? b['errorMessage'] ?? null,
              status: b['status'] ?? null,
              taskId: b['taskId'] ?? null,
              errorMessages: b['errorMessages'] ?? null,
              failedReason: b['failedReason'] ?? (b['data'] && typeof b['data'] === 'object' && !Array.isArray(b['data']) ? (b['data'] as Record<string, unknown>)['failedReason'] ?? null : null)
            }
          } else if (typeof body === 'string') {
            safe = body.slice(0, 300)
          }
          log(evt.httpStatus >= 400 ? 'warn' : 'info', `RunningHub 上游响应: ${evt.step}`, {
            httpStatus: evt.httpStatus,
            path: evt.path,
            body: safe
          })
        }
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
            model: cfg.vlmModel?.trim() || cfg.model,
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
    const assetService = createAssetService({ getDb: (p) => projectService.getDb(p) })
    /**
     * 自学习复盘的 VLM 调用：复用现有 LLM 配置与 Key。
     * 只发 5 帧画面 + 提示词 + 参考图清单 + 分镜文字，要求模型只回 JSON 建议。
     */
    const selfLearnAnalyze: SelfLearnAnalyzer = async (input) => {
      const cfg = llmConfigService.get()
      const key = secretService.get(cfg.provider)
      if (!key) {
        throw appError('auth', 'AUTH', `未配置 ${cfg.provider} Key：请到设置页填写后再做自学习复盘`)
      }
      const refLegend =
        input.refs.length === 0
          ? '（本段没有可用参考图清单）'
          : input.refs
              .map((ref) => `@图片${ref.order} = ${ref.name}（${ref.source}）${ref.exists ? '' : '｜缺图'}`)
              .join('\n')
      const lessons = input.lessons.length === 0 ? '（暂无）' : input.lessons.map((l) => `- ${l}`).join('\n')
      const parts: { type: string; text?: string; image_url?: { url: string } }[] = [
        {
          type: 'text',
          text: `你是短剧视频复盘导演。下面是同一段成片的 5 帧画面（10%/30%/50%/70%/90%）、生成时用的提示词、参考图清单、分镜文字。
请重点检查：
1) 参考图职责是否被写错或读错：场景被当人物、道具被当武器、人物图不像；
2) 画面里是否多出参考图之外的人或手；
3) 时长/画幅/参考图张数等参数是否匹配；
4) 下次写提示词必须遵守的通用经验。

只输出 JSON，不要 Markdown、不要解释：
{"summary":"一句话总结","suggestions":[{"type":"prompt|reference|params|rule","title":"","problem":"","fix":"","revisedPrompt":"仅 prompt 类型给完整修订提示词"}]}
硬约束：
- 建议必须具体可执行，3–6 条。
- prompt 类型必须给完整修订版提示词（保留台词标注与 @图片N 编号，不得删台词）。
- reference 类型只说明参考图该怎么补/换，不要假装已经改了图。
- params 类型只描述参数问题，不要自行修改段参数。
- 已确认经验必须继续遵守。

【提示词】
${input.prompt}

【参考图清单】
${refLegend}

【分镜文字】
${input.storyboardText || '（无分镜）'}

【本项目已确认的优化经验】
${lessons}`
        }
      ]
      for (const frame of input.frames) {
        const abs = isAbsolute(frame) ? frame : join(input.projectPath, frame)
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
          model: cfg.vlmModel?.trim() || cfg.model,
          messages: [{ role: 'user', content: parts }],
          max_tokens: 3000,
          temperature: 0.2
        })
      })
      if (!resp.ok) {
        throw appError('run', 'PROVIDER_ERROR', `自学习 VLM 请求失败（${resp.status}）：${(await resp.text()).slice(0, 200)}`)
      }
      const body = (await resp.json()) as {
        choices?: { message?: { content?: string } }[]
        opencode?: { list_cost?: number }
      }
      const content = body.choices?.[0]?.message?.content ?? ''
      if (!content.trim()) {
        throw appError('run', 'PROVIDER_ERROR', '自学习 VLM 返回空内容')
      }
      const cost = Number(body.opencode?.list_cost ?? 0)
      return {
        ok: true as const,
        content,
        usage: {
          provider: cfg.provider,
          model: cfg.vlmModel?.trim() || cfg.model,
          ...(Number.isFinite(cost) && cost > 0 ? { costAmount: cost, costUnit: 'USD' } : {})
        }
      }
    }
    const selfLearnService = createSelfLearnService({
      getDb: (p) => projectService.getDb(p),
      prompt: promptService,
      referencesOf: ({ projectPath, segmentNo, episodeId }) => {
        try {
          return assetService
            .manifest({
              projectPath,
              segmentNo,
              ...(episodeId ? { episodeId } : {})
            })
            .refs.map((ref) => ({
              order: ref.order,
              name: ref.name,
              path: ref.path,
              exists: ref.exists,
              source: ref.source
            }))
        } catch {
          return []
        }
      },
      onUsage: (info) => {
        usageService.record({
          projectPath: info.projectPath,
          kind: 'llm',
          provider: info.provider,
          model: info.model,
          ...(info.costAmount !== undefined ? { costAmount: info.costAmount } : {}),
          ...(info.costUnit ? { costUnit: info.costUnit } : {}),
          refId: `selfLearn:${info.segmentNo}`,
          meta: { task: 'self-learn-review', segmentNo: info.segmentNo }
        })
      }
    })
    registerSelfLearnChannels(selfLearnService, () => selfLearnAnalyze)
    const generationService = createGenerationService({
      getDb: (p) => projectService.getDb(p),
      // 单段生成也要走同一套参考图/音频解析：场景图 → 角色 → 道具，并受档案能力截断
      referencesFor: (projectPath, segmentNo, profileId, episodeId) => {
        try {
          return assetService
            .manifest({
              projectPath,
              segmentNo,
              ...(profileId ? { profileId } : {}),
              ...(episodeId ? { episodeId } : {})
            })
            .refs.filter((r) => r.exists)
            .map((r) => r.path)
        } catch {
          return []
        }
      },
      audioRefsFor: (projectPath, segmentNo, profileId, episodeId) => {
        try {
          return audioAssignService
            .allocateSegment({
              projectPath,
              segmentNo,
              ...(profileId ? { profileId } : {}),
              ...(episodeId ? { episodeId } : {})
            })
            .clips.map((c) => c.path)
        } catch {
          return []
        }
      },
      // 单镜头生成只带该镜 speaker 的音色；其余角色的参考音不带，避免说错人
      shotAudioRefsFor: (projectPath, shot, profileId, episodeId) => {
        try {
          const allocation = audioAssignService.allocateSegment({
            projectPath,
            segmentNo: shot.segmentNo,
            ...(profileId ? { profileId } : {}),
            ...(episodeId ? { episodeId } : {})
          })
          const speaker = (shot.speaker ?? '').trim()
          const clips = speaker && speaker !== '未知'
            ? allocation.clips.filter((clip) => clip.character === speaker)
            : allocation.clips
          return clips.map((clip) => clip.path)
        } catch {
          return []
        }
      }
    })
    const batchService = createBatchService({
      getDb: (p) => projectService.getDb(p),
      generation: generationService,
      audioRefs: (projectPath, segmentNo, profileId, episodeId) => {
        try {
          return audioAssignService
            .allocateSegment({
              projectPath,
              segmentNo,
              ...(profileId ? { profileId } : {}),
              ...(episodeId ? { episodeId } : {})
            })
            .clips.map((c) => c.path)
        } catch {
          return []
        }
      },
      references: (projectPath, segmentNo, profileId, episodeId) => {
        try {
          return assetService
            .manifest({
              projectPath,
              segmentNo,
              ...(profileId ? { profileId } : {}),
              ...(episodeId ? { episodeId } : {})
            })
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
        // 用 resolve 归一化再比前缀：项目路径可能带正斜杠（手工写入的 recent-projects、脚本传入等），
        // 直接字符串比前缀会因 `D:/a/b` vs `D:\a\b` 判成越界，导致整页图片/视频全部 403。
        const root = resolve(activeProjectPath)
        const abs = resolve(root, rel)
        if (abs !== root && !abs.startsWith(root + sep)) return new Response('forbidden', { status: 403 })
        if (!existsSync(abs)) return new Response('not found', { status: 404 })
        const ext = abs.split('.').pop()?.toLowerCase() ?? ''
        const mime =
          ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'mp4' ? 'video/mp4' : ext === 'wav' ? 'audio/wav' : ext === 'mp3' ? 'audio/mpeg' : 'application/octet-stream'
        // 视频/音频按 Range 请求时交给 file:// 加载器（天然支持 206），避免整文件返回导致预览卡顿。
        const range = req.headers.get('range')
        if (range) {
          const upstream = await net.fetch(pathToFileURL(abs).toString(), { headers: { range } })
          const headers = new Headers(upstream.headers)
          headers.set('content-type', mime)
          headers.set('accept-ranges', 'bytes')
          return new Response(upstream.body, { status: upstream.status, headers })
        }
        // 一律异步读：这是主进程，同步读几 MB 的图/视频会把 UI 线程卡住，
        // 开着系统文件框时表现为窗口「无响应」+ 鼠标旁闪忙碌圈。
        const body = await readFile(abs)
        return new Response(body, { headers: { 'content-type': mime, 'accept-ranges': 'bytes' } })
      } catch (e) {
        return new Response(String(e), { status: 500 })
      }
    })
    recoveryHandler = (projectPath) => {
      activeProjectPath = projectPath
      // 工作流档案：本项目有的→同步进用户级库；本项目一条都没有→拿库里的当默认
      const wfDb = projectService.getDb(projectPath)
      if (wfDb) {
        try {
          workflowLibrary.syncFromProject(wfDb)
          const seeded = workflowLibrary.seedProject(wfDb)
          if (seeded > 0) log('info', '已从用户默认档案库复制工作流档案', { projectPath, seeded })
        } catch (e) {
          log('warn', '工作流档案同步失败', { projectPath, error: String(e) })
        }
      }
      const interrupted = generationService.recover({ projectPath })
      const reconciled = batchService.reconcile({ projectPath })
      auditService.record({
        projectPath,
        action: 'project.recover',
        payload: { interrupted: interrupted.interrupted, finishedBatches: reconciled.finished }
      })
    }
    // RunningHub 素材上传缓存（跨段/重跑免重复传相同人设图/场景图/音色，30 分钟自动过期，失效自动重传）
    const runningHubUploadCache = new Map<string, { fileName: string; cachedAt: number }>()
    const executorFor = (projectPath: string): ReturnType<typeof createRunningHubExecutor> => {
      const videoCfg = llmConfigService.get()
      return createRunningHubExecutor(projectPath, {
        getDb: (p) => projectService.getDb(p),
        client: getRunningHub(),
        instanceType: videoCfg.videoInstanceType,
        dynamicPruneUnusedSlots: videoCfg.videoDynamicPruneSlots,
        uploadCache: runningHubUploadCache,
        uploadCacheNamespace: `${videoCfg.videoProvider}:${videoCfg.videoBaseUrl}`,
        ffmpegPath: process.env['DC_FFMPEG'],
        silencePath: [join(process.resourcesPath, 'templates', 'silence-2s.wav'), join(app.getAppPath(), '..', '..', 'templates', 'silence-2s.wav')].find(
          (c) => existsSync(c)
        ),
        onUsage: (info) => {
          usageService.record({
            projectPath: info.projectPath,
            kind: 'video',
            ...(info.episodeId ? { episodeId: info.episodeId } : {}),
            provider: 'runninghub',
            refId: info.taskId,
            ...(typeof info.costCoins === 'number' ? { costAmount: info.costCoins, costUnit: 'coins' } : {}),
            meta: {
              segmentNo: info.segmentNo,
              elapsedMs: info.elapsedMs,
              ...(typeof info.durationSec === 'number' ? { durationSec: info.durationSec } : {})
            }
          })
        }
      })
    }
    registerGenerationChannels(generationService, executorFor, auditService)
    registerBatchChannels(batchService)
    registerCostChannels(createCostService({ getDb: (p) => projectService.getDb(p) }))
    const imageService = createImageService({
      getDb: (p) => projectService.getDb(p),
      onUsage: (info) => {
        usageService.record({
          projectPath: info.projectPath,
          kind: 'image',
          ...(info.episodeId ? { episodeId: info.episodeId } : {}),
          provider: info.provider,
          refId: info.assetId,
          meta: { references: info.references }
        })
      }
    })
    registerAssetChannels(
      assetService,
      imageService,
      getImageProvider,
      createAssetImageGenerationService({ getDb: (p) => projectService.getDb(p), images: imageService }),
      createAssetPhaseService({ getDb: (p) => projectService.getDb(p), images: imageService }),
      createSceneViewsService({ getDb: (p) => projectService.getDb(p), images: imageService })
    )

    registerStoryboardFrameChannels(
      createStoryboardFrameService({
        getDb: (p) => projectService.getDb(p),
        images: imageService,
        getProvider: getImageProvider
      }),
      getLlm
    )

    const characterService = createCharacterService({ getDb: (p) => projectService.getDb(p) })
    const storySettingService = createStorySettingService({ getDb: (p) => projectService.getDb(p) })
    registerStorySettingChannels(storySettingService)
    const characterViewService = createCharacterViewService({
      getDb: (p) => projectService.getDb(p),
      images: imageService
    })
    registerCharacterChannels(characterService, characterViewService, getImageProvider)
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
          batchService.create({
            projectPath,
            segmentFrom: args.segmentFrom,
            segmentTo: args.segmentTo,
            episodeId: args.episodeId
          })
          const r = await generationService.runQueue({
            projectPath,
            episodeId: args.episodeId,
            executor: executorFor(projectPath)
          })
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
