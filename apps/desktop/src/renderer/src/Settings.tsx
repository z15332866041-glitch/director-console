import { useEffect, useState } from 'react'
import type { KeyTestResult, Project, ProviderId, SecretInfo } from '@dc/contracts'
import { Button, Input, Select } from './ui/primitives'
import { RunningHubGuide } from './app/RunningHubGuide'
import './settings.css'

interface LlmPresetView {
  id: string
  label: string
  provider: ProviderId
  baseUrl: string
  models: string[]
  notes?: string
  headers?: Record<string, string>
}

interface ImageProviderView {
  id: string
  label: string
  protocol: string
  defaultBaseUrl: string
  defaultModel: string
  models: string[]
  keyProvider: ProviderId
  keyFallbacks: ProviderId[]
}

interface VideoProviderView {
  id: string
  label: string
  protocol: string
  defaultBaseUrl: string
  keyProvider: ProviderId
  keyFallbacks: ProviderId[]
}

interface AudioProviderView {
  id: string
  label: string
  protocol: string
  region: 'cn' | 'intl'
  defaultBaseUrl: string
  baseUrlFallbacks: string[]
  keyProvider: ProviderId
  keyFallbacks: ProviderId[]
}

interface ProviderCatalog {
  image: ImageProviderView[]
  video: VideoProviderView[]
  audio: AudioProviderView[]
  keyProviders: { id: ProviderId; label: string }[]
}

const EMPTY_CATALOG: ProviderCatalog = { image: [], video: [], audio: [], keyProviders: [] }

interface InlineStatus {
  ok: boolean
  text: string
  muted?: boolean
}

interface KeyFieldProps {
  id: string
  value: string
  placeholder: string
  visible: boolean
  onChange: (value: string) => void
  onToggle: () => void
}

const PROVIDER_ORDER: ProviderId[] = ['openai', 'agnes', 'runninghub', 'seedance', 'jimeng', 'minimax']

const KEY_EMPTY_PLACEHOLDER = '粘贴 Key（至少 8 位）'

function statusClass(status: InlineStatus): string {
  if (status.muted) return 'settings-status settings-status-muted'
  return status.ok ? 'settings-status settings-status-ok' : 'settings-status settings-status-bad'
}

function fromTestResult(result: KeyTestResult, muted = false): InlineStatus {
  return {
    ok: result.ok,
    muted: muted && !result.ok,
    text: `${result.message}${result.latencyMs != null ? ` · ${result.latencyMs} ms` : ''}`
  }
}

function errorText(code: string, message: string): InlineStatus {
  return { ok: false, text: `${code}: ${message}` }
}

function KeyField({ id, value, placeholder, visible, onChange, onToggle }: KeyFieldProps): React.JSX.Element {
  return (
    <div className="key-field">
      <Input
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
      />
      <Button type="button" variant="ghost" className="key-toggle" onClick={onToggle}>
        {visible ? '隐藏' : '显示'}
      </Button>
    </div>
  )
}

export default function Settings({ project }: { project: Project | null }): React.JSX.Element {
  const [keys, setKeys] = useState<SecretInfo[]>([])
  const [presets, setPresets] = useState<LlmPresetView[]>([])
  const [presetId, setPresetId] = useState('custom')

  const [llmProvider, setLlmProvider] = useState<ProviderId>('openai')
  const [llmBaseUrl, setLlmBaseUrl] = useState('')
  const [llmModel, setLlmModel] = useState('')
  const [vlmModel, setVlmModel] = useState('')
  const [llmHeaders, setLlmHeaders] = useState('{}')
  // 请求头控件默认完全隐藏：只有「预设自带 headers」或「已保存配置里的 headers 非空」才渲染。
  const [savedHeaders, setSavedHeaders] = useState<Record<string, string>>({})
  const [textKey, setTextKey] = useState('')
  const [showTextKey, setShowTextKey] = useState(false)
  const [llmStatus, setLlmStatus] = useState<InlineStatus | null>(null)
  const [llmSaving, setLlmSaving] = useState(false)
  const [llmTesting, setLlmTesting] = useState(false)

  const [catalog, setCatalog] = useState<ProviderCatalog>(EMPTY_CATALOG)
  const [imageKey, setImageKey] = useState('')
  const [imageProvider, setImageProvider] = useState('')
  const [imageBaseUrl, setImageBaseUrl] = useState('')
  const [imageModel, setImageModel] = useState('')
  const [imageHeaders, setImageHeaders] = useState('{}')
  const [savedImageHeaders, setSavedImageHeaders] = useState<Record<string, string>>({})
  const [imageKeyProvider, setImageKeyProvider] = useState<ProviderId>('agnes')
  const [showImageKey, setShowImageKey] = useState(false)
  const [imageStatus, setImageStatus] = useState<InlineStatus | null>(null)
  const [imageSaving, setImageSaving] = useState(false)
  const [imageTesting, setImageTesting] = useState(false)

  const [videoKey, setVideoKey] = useState('')
  const [videoProvider, setVideoProvider] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const [videoBaseUrl, setVideoBaseUrl] = useState('')
  const [videoHeaders, setVideoHeaders] = useState('{}')
  const [savedVideoHeaders, setSavedVideoHeaders] = useState<Record<string, string>>({})
  const [videoKeyProvider, setVideoKeyProvider] = useState<ProviderId>('runninghub')
  const [videoInstanceType, setVideoInstanceType] = useState<'default' | 'plus' | 'ultra'>('plus')
  const [videoDynamicPruneSlots, setVideoDynamicPruneSlots] = useState(true)
  const [showVideoKey, setShowVideoKey] = useState(false)
  const [videoStatus, setVideoStatus] = useState<InlineStatus | null>(null)
  const [videoSaving, setVideoSaving] = useState(false)
  const [videoTesting, setVideoTesting] = useState(false)

  const [audioKey, setAudioKey] = useState('')
  const [audioProvider, setAudioProvider] = useState('minimax-cn')
  const [audioBaseUrl, setAudioBaseUrl] = useState('')
  const [showAudioKey, setShowAudioKey] = useState(false)
  const [audioStatus, setAudioStatus] = useState<InlineStatus | null>(null)
  const [audioSaving, setAudioSaving] = useState(false)

  const [engineStatus, setEngineStatus] = useState<InlineStatus | null>(null)
  const [enginePinging, setEnginePinging] = useState(false)

  const [proxy, setProxy] = useState('')
  const [proxyStatus, setProxyStatus] = useState<InlineStatus | null>(null)
  const [proxySaving, setProxySaving] = useState(false)
  const [vlmEnabled, setVlmEnabled] = useState(false)
  const [vlmCost, setVlmCost] = useState('0')
  const [vlmStatus, setVlmStatus] = useState<InlineStatus | null>(null)
  const [vlmSaving, setVlmSaving] = useState(false)

  const [rowBusy, setRowBusy] = useState<ProviderId | null>(null)
  const [rowStatus, setRowStatus] = useState<Partial<Record<ProviderId, InlineStatus>>>({})
  const [deleteBusy, setDeleteBusy] = useState<ProviderId | null>(null)
  const [pageError, setPageError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const [keysResult, presetsResult, llmResult, catalogResult] = await Promise.all([
        window.dc.settings.listKeys(),
        window.dc.settings.llmPresets(),
        window.dc.settings.getLlm(),
        window.dc.settings.providerCatalog()
      ])
      if (!alive) return

      if (keysResult.ok) setKeys(keysResult.data)
      else setPageError(`${keysResult.error.code}: ${keysResult.error.message}`)

      const loadedPresets = presetsResult.ok ? presetsResult.data : []
      if (presetsResult.ok) setPresets(loadedPresets)

      const loadedCatalog: ProviderCatalog = catalogResult.ok ? catalogResult.data : EMPTY_CATALOG
      setCatalog(loadedCatalog)

      if (llmResult.ok) {
        const config = llmResult.data
        setLlmProvider(config.provider)
        setLlmBaseUrl(config.baseUrl)
        setLlmModel(config.model)
        setVlmModel(config.vlmModel ?? '')
        setLlmHeaders(JSON.stringify(config.headers ?? {}, null, 2))
        setSavedHeaders(config.headers ?? {})
        setImageProvider(config.imageProvider)
        setImageBaseUrl(config.imageBaseUrl)
        setImageModel(config.imageModel)
        setImageHeaders(JSON.stringify(config.imageHeaders ?? {}, null, 2))
        setSavedImageHeaders(config.imageHeaders ?? {})
        setImageKeyProvider(
          config.imageKeyProvider ??
            loadedCatalog.image.find((p) => p.id === config.imageProvider)?.keyProvider ??
            'agnes'
        )
        setVideoProvider(config.videoProvider)
        setVideoBaseUrl(config.videoBaseUrl)
        setVideoHeaders(JSON.stringify(config.videoHeaders ?? {}, null, 2))
        setSavedVideoHeaders(config.videoHeaders ?? {})
        setVideoKeyProvider(
          config.videoKeyProvider ??
            loadedCatalog.video.find((p) => p.id === config.videoProvider)?.keyProvider ??
            'runninghub'
        )
        setVideoInstanceType(config.videoInstanceType ?? 'plus')
        setVideoDynamicPruneSlots(config.videoDynamicPruneSlots !== false)
        setProxy(config.proxy ?? '')
        setAudioProvider(config.audioProvider)
        setAudioBaseUrl(config.audioBaseUrl)
        const matched = loadedPresets.find(
          (p) => p.provider === config.provider && p.baseUrl.length > 0 && p.baseUrl === config.baseUrl
        )
        setPresetId(matched?.id ?? 'custom')
      } else {
        setPageError(`${llmResult.error.code}: ${llmResult.error.message}`)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  const refreshKeys = async (): Promise<void> => {
    const result = await window.dc.settings.listKeys()
    if (result.ok) setKeys(result.data)
    else setPageError(`${result.error.code}: ${result.error.message}`)
  }

  const activePreset = presets.find((p) => p.id === presetId)
  // 请求头区块只在这两种情况下出现：选中预设自带 headers，或已保存配置里 headers 非空。
  // 没有手动展开入口，其余情况下这一行完全不渲染（不占位、不留链接）。
  const showHeaders =
    Object.keys(activePreset?.headers ?? {}).length > 0 || Object.keys(savedHeaders).length > 0

  const providerName = (provider: ProviderId): string =>
    catalog.keyProviders.find((entry) => entry.id === provider)?.label ?? provider
  const imageDef = catalog.image.find((p) => p.id === imageProvider) ?? catalog.image[0]
  const videoDef = catalog.video.find((p) => p.id === videoProvider) ?? catalog.video[0]
  const audioDef = catalog.audio.find((p) => p.id === audioProvider) ?? catalog.audio[0]
  const imageKeyOptions = [...new Set(catalog.image.flatMap((p) => [p.keyProvider, ...p.keyFallbacks]))]
  const videoKeyOptions = [...new Set(catalog.video.flatMap((p) => [p.keyProvider, ...p.keyFallbacks]))]
  const showImageHeaders = Object.keys(savedImageHeaders).length > 0
  const showVideoHeaders = Object.keys(savedVideoHeaders).length > 0

  const savedTail = (provider: ProviderId): string | null =>
    keys.find((entry) => entry.provider === provider)?.tail4 ?? null

  const keyPlaceholder = (provider: ProviderId): string => {
    const tail = savedTail(provider)
    return tail ? `已保存 ****${tail}，留空则不修改` : KEY_EMPTY_PLACEHOLDER
  }

  const applyPreset = (id: string): void => {
    setPresetId(id)
    setLlmStatus(null)
    const preset = presets.find((p) => p.id === id)
    if (!preset) return
    setLlmProvider(preset.provider)
    if (preset.baseUrl) setLlmBaseUrl(preset.baseUrl)
    if (preset.models[0]) setLlmModel(preset.models[0])
    setLlmHeaders(JSON.stringify(preset.headers ?? {}, null, 2))
  }

  const parseHeaderJson = (text: string, report: (message: string) => void): Record<string, string> | null => {
    let parsed: unknown
    try {
      parsed = JSON.parse(text.trim() || '{}')
    } catch {
      report('额外请求头需为 JSON 对象')
      return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      report('额外请求头需为 JSON 对象')
      return null
    }
    const headers: Record<string, string> = {}
    for (const [name, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof raw !== 'string') {
        report(`请求头「${name}」需为字符串`)
        return null
      }
      headers[name] = raw
    }
    return headers
  }

  const saveLlm = async (): Promise<void> => {
    const headers = parseHeaderJson(llmHeaders, (text) => setLlmStatus({ ok: false, text }))
    if (!headers) return

    const pendingKey = textKey.trim()
    if (pendingKey && pendingKey.length < 8) {
      setLlmStatus({ ok: false, text: 'Key 至少 8 位' })
      return
    }

    setLlmSaving(true)
    setLlmStatus(null)

    if (pendingKey) {
      const keyResult = await window.dc.settings.setKey({ provider: llmProvider, key: pendingKey })
      if (!keyResult.ok) {
        setLlmSaving(false)
        setLlmStatus(errorText(keyResult.error.code, keyResult.error.message))
        return
      }
      setTextKey('')
      await refreshKeys()
    }

    const result = await window.dc.settings.setLlm({
      provider: llmProvider,
      baseUrl: llmBaseUrl.trim(),
      model: llmModel.trim(),
      vlmModel: vlmModel.trim(),
      headers
    })
    setLlmSaving(false)
    if (result.ok) {
      setSavedHeaders(headers)
      setLlmStatus({ ok: true, text: '已保存' })
    } else {
      setLlmStatus(errorText(result.error.code, result.error.message))
    }
  }

  const testLlm = async (): Promise<void> => {
    setLlmTesting(true)
    setLlmStatus(null)
    const result = await window.dc.settings.testKey({ provider: llmProvider })
    setLlmTesting(false)
    if (result.ok) setLlmStatus(fromTestResult(result.data))
    else setLlmStatus(errorText(result.error.code, result.error.message))
  }

  const saveImage = async (): Promise<void> => {
    const headers = parseHeaderJson(imageHeaders, (text) => setImageStatus({ ok: false, text }))
    if (!headers) return

    const key = imageKey.trim()
    if (key && key.length < 8) {
      setImageStatus({ ok: false, text: 'Key 至少 8 位' })
      return
    }

    setImageSaving(true)
    setImageStatus(null)

    if (key) {
      const keyResult = await window.dc.settings.setKey({ provider: imageKeyProvider, key })
      if (!keyResult.ok) {
        setImageSaving(false)
        setImageStatus(errorText(keyResult.error.code, keyResult.error.message))
        return
      }
      setImageKey('')
      await refreshKeys()
    }

    const result = await window.dc.settings.setLlm({
      imageProvider,
      imageBaseUrl: imageBaseUrl.trim(),
      imageModel: imageModel.trim(),
      imageHeaders: headers,
      imageKeyProvider
    })
    setImageSaving(false)
    if (result.ok) {
      setSavedImageHeaders(headers)
      setImageStatus({ ok: true, text: '已保存' })
    } else {
      setImageStatus(errorText(result.error.code, result.error.message))
    }
  }

  const testImage = async (): Promise<void> => {
    setImageTesting(true)
    setImageStatus(null)
    const result = await window.dc.settings.testKey({ provider: imageKeyProvider })
    setImageTesting(false)
    if (result.ok) setImageStatus(fromTestResult(result.data))
    else setImageStatus(errorText(result.error.code, result.error.message))
  }

  const saveVideo = async (): Promise<void> => {
    const headers = parseHeaderJson(videoHeaders, (text) => setVideoStatus({ ok: false, text }))
    if (!headers) return

    const key = videoKey.trim()
    if (key && key.length < 8) {
      setVideoStatus({ ok: false, text: 'Key 至少 8 位' })
      return
    }

    setVideoSaving(true)
    setVideoStatus(null)

    if (key) {
      const keyResult = await window.dc.settings.setKey({ provider: videoKeyProvider, key })
      if (!keyResult.ok) {
        setVideoSaving(false)
        setVideoStatus(errorText(keyResult.error.code, keyResult.error.message))
        return
      }
      setVideoKey('')
      await refreshKeys()
    }

    const result = await window.dc.settings.setLlm({
      videoProvider,
      videoBaseUrl: videoBaseUrl.trim(),
      videoHeaders: headers,
      videoKeyProvider,
      videoInstanceType,
      videoDynamicPruneSlots
    })
    setVideoSaving(false)
    if (result.ok) {
      setSavedVideoHeaders(headers)
      setVideoStatus({ ok: true, text: '已保存' })
    } else {
      setVideoStatus(errorText(result.error.code, result.error.message))
    }
  }

  const testVideo = async (): Promise<void> => {
    setVideoTesting(true)
    setVideoStatus(null)
    const result = await window.dc.settings.testKey({ provider: videoKeyProvider })
    setVideoTesting(false)
    if (result.ok) setVideoStatus(fromTestResult(result.data))
    else setVideoStatus(errorText(result.error.code, result.error.message))
  }

  /**
   * 音色设计的「测试连通性」只做只读校验，不发请求、不扣额度：
   * 没存 Key 直接报错，存了 Key 生成时再验证。
   */
  const testAudio = (): void => {
    const pending = audioKey.trim()
    if (pending && pending.length < 8) {
      setAudioStatus({ ok: false, text: 'Key 至少 8 位' })
      return
    }
    if (pending) {
      setAudioStatus({ ok: true, text: 'Key 未保存：点「保存」后生成时验证' })
      return
    }
    if (!savedTail('minimax')) {
      setAudioStatus({ ok: false, text: '还没有 MiniMax Key：填入后点「保存」' })
      return
    }
    setAudioStatus({ ok: true, text: '已保存，生成时验证' })
  }

  const saveAudio = async (): Promise<void> => {
    const key = audioKey.trim()
    if (key && key.length < 8) {
      setAudioStatus({ ok: false, text: 'Key 至少 8 位' })
      return
    }

    setAudioSaving(true)
    setAudioStatus(null)

    if (key) {
      const keyResult = await window.dc.settings.setKey({ provider: 'minimax', key })
      if (!keyResult.ok) {
        setAudioSaving(false)
        setAudioStatus(errorText(keyResult.error.code, keyResult.error.message))
        return
      }
      setAudioKey('')
      await refreshKeys()
    }

    const result = await window.dc.settings.setLlm({ audioProvider, audioBaseUrl: audioBaseUrl.trim() })
    setAudioSaving(false)
    if (result.ok) setAudioStatus({ ok: true, text: '已保存' })
    else setAudioStatus(errorText(result.error.code, result.error.message))
  }

  const saveProxy = async (): Promise<void> => {
    setProxySaving(true)
    setProxyStatus(null)
    const r = await window.dc.settings.setLlm({ proxy: proxy.trim() })
    setProxySaving(false)
    setProxyStatus(
      r.ok
        ? { ok: true, text: proxy.trim() ? '代理已生效' : '已改为跟随系统代理' }
        : { ok: false, text: `${r.error.code}: ${r.error.message}` }
    )
  }

  const pingEngine = async (): Promise<void> => {
    setEnginePinging(true)
    setEngineStatus(null)
    const result = await window.dc.engine.ping()
    setEnginePinging(false)
    if (result.ok) {
      setEngineStatus({
        ok: result.data.pong,
        text: result.data.pong
          ? `Python sidecar 正常 · v${result.data.version}`
          : `Python sidecar 未响应 · v${result.data.version}`
      })
    } else {
      setEngineStatus(errorText(result.error.code, result.error.message))
    }
  }

  const saveVlm = async (): Promise<void> => {
    if (!project) {
      setVlmStatus({ ok: false, text: '需先打开项目' })
      return
    }
    const cost = Number(vlmCost)
    if (!Number.isFinite(cost) || cost < 0) {
      setVlmStatus({ ok: false, text: '成本需为不小于 0 的数字' })
      return
    }
    setVlmSaving(true)
    setVlmStatus(null)
    const result = await window.dc.qc.setVlm({
      projectPath: project.path,
      enabled: vlmEnabled,
      costPerCheck: cost
    })
    setVlmSaving(false)
    if (result.ok) setVlmStatus({ ok: true, text: '已保存' })
    else setVlmStatus(errorText(result.error.code, result.error.message))
  }

  const testSavedKey = async (provider: ProviderId): Promise<void> => {
    // minimax 没有只读探活接口：不真实调用，避免扣额度
    if (provider === 'minimax') {
      setRowStatus((previous) => ({ ...previous, minimax: { ok: true, muted: true, text: '已保存，生成时验证' } }))
      return
    }
    setRowBusy(provider)
    const result = await window.dc.settings.testKey({ provider })
    setRowBusy(null)
    const localOnly = provider === 'jimeng' || provider === 'seedance'
    const next: InlineStatus = result.ok
      ? fromTestResult(result.data, localOnly)
      : errorText(result.error.code, result.error.message)
    setRowStatus((previous) => ({ ...previous, [provider]: next }))
  }

  const deleteSavedKey = async (provider: ProviderId): Promise<void> => {
    setDeleteBusy(provider)
    const result = await window.dc.settings.deleteKey({ provider })
    setDeleteBusy(null)
    if (result.ok) {
      setRowStatus((previous) => {
        const next = { ...previous }
        delete next[provider]
        return next
      })
      await refreshKeys()
    } else {
      setPageError(`${result.error.code}: ${result.error.message}`)
    }
  }

  const savedKeys = PROVIDER_ORDER.map((provider) => ({
    provider,
    info: keys.find((entry) => entry.provider === provider)
  })).filter((entry): entry is { provider: ProviderId; info: SecretInfo } => Boolean(entry.info))

  const busyOnRows = rowBusy !== null || deleteBusy !== null

  const navSections = [
    { id: 'settings-llm-title', label: '文本模型' },
    { id: 'settings-image-title', label: '生图模型' },
    { id: 'settings-video-title', label: '生视频模型' },
    { id: 'settings-audio-title', label: '音色设计' },
    { id: 'settings-engine-title', label: '本地引擎与质量' },
    { id: 'settings-keys-title', label: '已保存密钥' }
  ]

  function jumpToSection(id: string): void {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="settings-page">
      <div className="page-head">
        <div>
          <h1 className="settings-title">设置</h1>
          <p className="subtitle">模型接入、音色服务、本地引擎与供应商密钥集中管理</p>
        </div>
      </div>

      <nav className="settings-nav toolbar-sticky" aria-label="设置分区跳转">
        {navSections.map((sec) => (
          <button
            key={sec.id}
            type="button"
            className="settings-nav-btn"
            onClick={() => jumpToSection(sec.id)}
          >
            {sec.label}
          </button>
        ))}
      </nav>

      {pageError ? (
        <p className="callout callout-warn" role="alert">
          {pageError}
        </p>
      ) : null}

      <section className="settings-block" aria-labelledby="settings-llm-title">
        <h2 id="settings-llm-title">文本模型</h2>

        <div className="settings-rows">
          <div className="settings-row">
            <label className="settings-label" htmlFor="llm-key">
              API Key
            </label>
            <div className="settings-control">
              <KeyField
                id="llm-key"
                value={textKey}
                placeholder={keyPlaceholder(llmProvider)}
                visible={showTextKey}
                onChange={(value) => {
                  setTextKey(value)
                  setLlmStatus(null)
                }}
                onToggle={() => setShowTextKey((value) => !value)}
              />
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="llm-base-url">
              接口地址
            </label>
            <div className="settings-control">
              <Input
                id="llm-base-url"
                value={llmBaseUrl}
                onChange={(e) => {
                  setLlmBaseUrl(e.target.value)
                  setLlmStatus(null)
                }}
                placeholder={activePreset?.baseUrl ?? ''}
                autoComplete="off"
                spellCheck={false}
              />
              <p className="settings-hint">只填到 /v1</p>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="llm-model">
              模型名
            </label>
            <div className="settings-control">
              <Input
                id="llm-model"
                value={llmModel}
                onChange={(e) => {
                  setLlmModel(e.target.value)
                  setLlmStatus(null)
                }}
                placeholder={activePreset?.models[0] ?? ''}
                list="llm-model-options"
                autoComplete="off"
                spellCheck={false}
              />
              <datalist id="llm-model-options">
                {(activePreset?.models ?? []).map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="llm-vlm-model">
              视觉模型
            </label>
            <div className="settings-control">
              <Input
                id="llm-vlm-model"
                value={vlmModel}
                onChange={(e) => setVlmModel(e.target.value)}
                placeholder="留空则复用上面的模型；建议填多模态模型"
                autoComplete="off"
                spellCheck={false}
              />
              <p className="settings-hint">质检抽检、自学习看片用这个模型，不影响文本抽取</p>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="llm-preset">
              预设
            </label>
            <div className="settings-control">
              <Select id="llm-preset" value={presetId} onChange={(e) => applyPreset(e.target.value)}>
                <option value="custom">自定义</option>
                {presets
                  .filter((p) => p.id !== 'custom' && (p.provider === 'openai' || p.provider === 'agnes'))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
              </Select>
            </div>
          </div>

          {showHeaders ? (
            <div className="settings-row">
              <label className="settings-label" htmlFor="llm-headers">
                请求头
              </label>
              <div className="settings-control">
                <textarea
                  id="llm-headers"
                  className="settings-json"
                  rows={2}
                  value={llmHeaders}
                  onChange={(e) => {
                    setLlmHeaders(e.target.value)
                    setLlmStatus(null)
                  }}
                  spellCheck={false}
                  placeholder={'{\n  "x-api-key": "..."\n}'}
                />
              </div>
            </div>
          ) : null}
        </div>

        <footer className="settings-actions">
          <Button type="button" variant="ghost" onClick={() => void testLlm()} disabled={llmTesting || llmSaving}>
            {llmTesting ? '测试中…' : '测试连通性'}
          </Button>
          <Button type="button" variant="primary" onClick={() => void saveLlm()} disabled={llmSaving || llmTesting}>
            {llmSaving ? '保存中…' : '保存'}
          </Button>
          {llmStatus ? (
            <span className={statusClass(llmStatus)} role="status">
              {llmStatus.text}
            </span>
          ) : null}
        </footer>
      </section>

      <section className="settings-block" aria-labelledby="settings-image-title">
        <h2 id="settings-image-title">生图模型</h2>

        <div className="settings-rows">
          <div className="settings-row">
            <label className="settings-label" htmlFor="image-provider">
              供应商
            </label>
            <div className="settings-control">
              <Select
                id="image-provider"
                value={imageProvider}
                onChange={(e) => {
                  const next = catalog.image.find((p) => p.id === e.target.value)
                  setImageProvider(e.target.value)
                  if (next) {
                    setImageBaseUrl(next.defaultBaseUrl)
                    setImageModel(next.defaultModel)
                    setImageKeyProvider(next.keyProvider)
                  }
                  setImageStatus(null)
                }}
              >
                {catalog.image.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="image-base">
              接口地址
            </label>
            <div className="settings-control">
              <Input
                id="image-base"
                value={imageBaseUrl}
                onChange={(e) => {
                  setImageBaseUrl(e.target.value)
                  setImageStatus(null)
                }}
                placeholder={imageDef?.defaultBaseUrl ?? ''}
              />
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="image-model">
              模型
            </label>
            <div className="settings-control">
              <Input
                id="image-model"
                value={imageModel}
                onChange={(e) => {
                  setImageModel(e.target.value)
                  setImageStatus(null)
                }}
                placeholder={imageDef?.defaultModel ?? ''}
                list="image-model-options"
              />
              <datalist id="image-model-options">
                {(imageDef?.models ?? []).map((model) => (
                  <option key={model} value={model} />
                ))}
              </datalist>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="image-key-provider">
              Key 来源
            </label>
            <div className="settings-control">
              <Select
                id="image-key-provider"
                value={imageKeyProvider}
                onChange={(e) => {
                  setImageKeyProvider(e.target.value as ProviderId)
                  setImageStatus(null)
                }}
              >
                {imageKeyOptions.map((provider) => (
                  <option key={provider} value={provider}>
                    {providerName(provider)}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="image-key">
              API Key
            </label>
            <div className="settings-control">
              <KeyField
                id="image-key"
                value={imageKey}
                placeholder={keyPlaceholder(imageKeyProvider)}
                visible={showImageKey}
                onChange={(value) => {
                  setImageKey(value)
                  setImageStatus(null)
                }}
                onToggle={() => setShowImageKey((value) => !value)}
              />
            </div>
          </div>

          {showImageHeaders ? (
            <div className="settings-row">
              <label className="settings-label" htmlFor="image-headers">
                请求头
              </label>
              <div className="settings-control">
                <textarea
                  id="image-headers"
                  className="settings-json"
                  rows={2}
                  value={imageHeaders}
                  onChange={(e) => {
                    setImageHeaders(e.target.value)
                    setImageStatus(null)
                  }}
                  spellCheck={false}
                  placeholder={'{\n  "x-api-key": "..."\n}'}
                />
              </div>
            </div>
          ) : null}
        </div>

        <footer className="settings-actions">
          <Button
            type="button"
            variant="ghost"
            onClick={() => void testImage()}
            disabled={imageTesting || imageSaving}
          >
            {imageTesting ? '测试中…' : '测试连通性'}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void saveImage()}
            disabled={imageSaving || imageTesting || (imageKey.trim().length > 0 && imageKey.trim().length < 8)}
          >
            {imageSaving ? '保存中…' : '保存'}
          </Button>
          {imageStatus ? (
            <span className={statusClass(imageStatus)} role="status">
              {imageStatus.text}
            </span>
          ) : null}
        </footer>
      </section>

      <section className="settings-block" aria-labelledby="settings-video-title">
        <h2 id="settings-video-title">生视频模型</h2>
        {videoProvider === 'runninghub' ? (
          <div className="row row-tight">
            <Button type="button" variant="ghost" onClick={() => setGuideOpen(true)}>
              接入向导
            </Button>
          </div>
        ) : null}

        <div className="settings-rows">
          <div className="settings-row">
            <label className="settings-label" htmlFor="video-provider">
              供应商
            </label>
            <div className="settings-control">
              <Select
                id="video-provider"
                value={videoProvider}
                onChange={(e) => {
                  const next = catalog.video.find((p) => p.id === e.target.value)
                  setVideoProvider(e.target.value)
                  if (next) {
                    setVideoBaseUrl(next.defaultBaseUrl)
                    setVideoKeyProvider(next.keyProvider)
                  }
                  setVideoStatus(null)
                }}
              >
                {catalog.video.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}（可扩展）
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="video-base">
              接口地址
            </label>
            <div className="settings-control">
              <Input
                id="video-base"
                value={videoBaseUrl}
                onChange={(e) => {
                  setVideoBaseUrl(e.target.value)
                  setVideoStatus(null)
                }}
                placeholder={videoDef?.defaultBaseUrl ?? ''}
              />
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="video-key-provider">
              Key 来源
            </label>
            <div className="settings-control">
              <Select
                id="video-key-provider"
                value={videoKeyProvider}
                onChange={(e) => {
                  setVideoKeyProvider(e.target.value as ProviderId)
                  setVideoStatus(null)
                }}
              >
                {videoKeyOptions.map((provider) => (
                  <option key={provider} value={provider}>
                    {providerName(provider)}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="video-key">
              API Key
            </label>
            <div className="settings-control">
              <KeyField
                id="video-key"
                value={videoKey}
                placeholder={keyPlaceholder(videoKeyProvider)}
                visible={showVideoKey}
                onChange={(value) => {
                  setVideoKey(value)
                  setVideoStatus(null)
                }}
                onToggle={() => setShowVideoKey((value) => !value)}
              />
            </div>
          </div>

          {videoProvider === 'runninghub' ? (
            <>
              <div className="settings-row">
                <label className="settings-label" htmlFor="video-instance-type">
                  算力档位
                </label>
                <div className="settings-control">
                  <Select
                    id="video-instance-type"
                    value={videoInstanceType}
                    onChange={(e) => {
                      setVideoInstanceType(e.target.value as 'default' | 'plus' | 'ultra')
                      setVideoStatus(null)
                    }}
                  >
                    <option value="plus">48G Plus（推荐，出片更快、不易爆显存）</option>
                    <option value="default">24G 标准档（默认）</option>
                    <option value="ultra">96G Ultra（超大显存）</option>
                  </Select>
                </div>
              </div>

              <div className="settings-row">
                <label className="settings-label" htmlFor="video-dynamic-prune">
                  空槽动态裁剪
                </label>
                <div className="settings-control">
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                    <input
                      id="video-dynamic-prune"
                      type="checkbox"
                      checked={videoDynamicPruneSlots}
                      onChange={(e) => {
                        setVideoDynamicPruneSlots(e.target.checked)
                        setVideoStatus(null)
                      }}
                    />
                    <span>按实际参考图/音频数量动态裁掉空槽位（不传 example.png / 静音占位）</span>
                  </label>
                </div>
              </div>
            </>
          ) : null}

          {showVideoHeaders ? (
            <div className="settings-row">
              <label className="settings-label" htmlFor="video-headers">
                请求头
              </label>
              <div className="settings-control">
                <textarea
                  id="video-headers"
                  className="settings-json"
                  rows={2}
                  value={videoHeaders}
                  onChange={(e) => {
                    setVideoHeaders(e.target.value)
                    setVideoStatus(null)
                  }}
                  spellCheck={false}
                  placeholder={'{\n  "x-api-key": "..."\n}'}
                />
              </div>
            </div>
          ) : null}
        </div>

        <footer className="settings-actions">
          <Button
            type="button"
            variant="ghost"
            onClick={() => void testVideo()}
            disabled={videoTesting || videoSaving}
          >
            {videoTesting ? '测试中…' : '测试连通性'}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void saveVideo()}
            disabled={videoSaving || videoTesting || (videoKey.trim().length > 0 && videoKey.trim().length < 8)}
          >
            {videoSaving ? '保存中…' : '保存'}
          </Button>
          {videoStatus ? (
            <span className={statusClass(videoStatus)} role="status">
              {videoStatus.text}
            </span>
          ) : null}
        </footer>
      </section>

      <section className="settings-block" aria-labelledby="settings-audio-title">
        <h2 id="settings-audio-title">音色设计</h2>

        <div className="settings-rows">
          <div className="settings-row">
            <label className="settings-label" htmlFor="audio-provider">
              供应商
            </label>
            <div className="settings-control">
              <Select
                id="audio-provider"
                value={audioProvider}
                onChange={(e) => {
                  const next = catalog.audio.find((p) => p.id === e.target.value)
                  setAudioProvider(e.target.value)
                  if (next) setAudioBaseUrl(next.defaultBaseUrl)
                  setAudioStatus(null)
                }}
              >
                {catalog.audio.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.region === 'cn' ? 'MiniMax 大陆' : 'MiniMax 海外'}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="audio-base">
              接口地址
            </label>
            <div className="settings-control">
              <Input
                id="audio-base"
                value={audioBaseUrl}
                onChange={(e) => {
                  setAudioBaseUrl(e.target.value)
                  setAudioStatus(null)
                }}
                placeholder={audioDef?.defaultBaseUrl ?? ''}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="audio-key">
              API Key
            </label>
            <div className="settings-control">
              <KeyField
                id="audio-key"
                value={audioKey}
                placeholder={keyPlaceholder('minimax')}
                visible={showAudioKey}
                onChange={(value) => {
                  setAudioKey(value)
                  setAudioStatus(null)
                }}
                onToggle={() => setShowAudioKey((value) => !value)}
              />
            </div>
          </div>
        </div>

        <footer className="settings-actions">
          <Button type="button" variant="ghost" onClick={testAudio} disabled={audioSaving}>
            测试连通性
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void saveAudio()}
            disabled={audioSaving || (audioKey.trim().length > 0 && audioKey.trim().length < 8)}
          >
            {audioSaving ? '保存中…' : '保存'}
          </Button>
          {audioStatus ? (
            <span className={statusClass(audioStatus)} role="status">
              {audioStatus.text}
            </span>
          ) : null}
        </footer>
      </section>

      <section className="settings-block" aria-labelledby="settings-engine-title">
        <h2 id="settings-engine-title">本地引擎与质量</h2>

        <div className="settings-rows">
          <div className="settings-row">
            <label className="settings-label" htmlFor="proxy-rules">
              网络代理
            </label>
            <div className="settings-control">
              <div className="settings-inline">
                <Input
                  id="proxy-rules"
                  value={proxy}
                  onChange={(e) => {
                    setProxy(e.target.value)
                    setProxyStatus(null)
                  }}
                  placeholder="http://127.0.0.1:7897（留空跟随系统）"
                  style={{ minWidth: 340 }}
                />
                <Button type="button" variant="ghost" onClick={() => void saveProxy()} disabled={proxySaving}>
                  {proxySaving ? '保存中…' : '保存'}
                </Button>
              </div>
              {proxyStatus ? (
                <span className={statusClass(proxyStatus)} role="status">
                  {proxyStatus.text}
                </span>
              ) : null}
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-label">Python sidecar</span>
            <div className="settings-control">
              <div className="settings-inline-actions">
                <Button type="button" variant="ghost" onClick={() => void pingEngine()} disabled={enginePinging}>
                  {enginePinging ? '自检中…' : '运行自检'}
                </Button>
                {engineStatus ? (
                  <span className={statusClass(engineStatus)} role="status">
                    {engineStatus.text}
                  </span>
                ) : null}
              </div>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="vlm-enabled">
              VLM 抽检
            </label>
            <div className="settings-control">
              <label className="settings-switch">
                <input
                  id="vlm-enabled"
                  type="checkbox"
                  checked={vlmEnabled}
                  onChange={(e) => {
                    setVlmEnabled(e.target.checked)
                    setVlmStatus(null)
                  }}
                  aria-label="启用 VLM 抽检"
                />
                <span className="settings-switch-track" aria-hidden="true">
                  <span className="settings-switch-thumb" />
                </span>
                <span>{vlmEnabled ? '已开启' : '已关闭'}</span>
              </label>
              <span style={{ color: 'var(--muted)', fontSize: 12 }}>对比成片与人设图，查换脸、服装冲突</span>
            </div>
          </div>

          <div className="settings-row">
            <label className="settings-label" htmlFor="vlm-cost">
              单次成本
            </label>
            <div className="settings-control">
              <div className="settings-inline">
                <Input
                  id="vlm-cost"
                  type="number"
                  min={0}
                  step={0.01}
                  value={vlmCost}
                  onChange={(e) => {
                    setVlmCost(e.target.value)
                    setVlmStatus(null)
                  }}
                />
                <span className="settings-unit">元 / 次</span>
              </div>
            </div>
          </div>
        </div>

        {!project ? <p className="settings-warn">需先在「项目」页打开项目</p> : null}

        <footer className="settings-actions">
          <Button type="button" variant="primary" onClick={() => void saveVlm()} disabled={vlmSaving || !project}>
            {vlmSaving ? '保存中…' : '保存'}
          </Button>
          {vlmStatus ? (
            <span className={statusClass(vlmStatus)} role="status">
              {vlmStatus.text}
            </span>
          ) : null}
        </footer>
      </section>

      <section className="settings-block" aria-labelledby="settings-keys-title">
        <h2 id="settings-keys-title">已保存的供应商密钥</h2>

        {savedKeys.length === 0 ? (
          <p className="settings-empty">尚未保存密钥</p>
        ) : (
          <ul className="key-list">
            {savedKeys.map(({ provider, info }) => {
              const row = rowStatus[provider]
              return (
                <li className="key-row" key={provider}>
                  <span className="key-name">{providerName(provider)}</span>
                  <span className="key-tail num">****{info.tail4}</span>
                  <div className="key-actions">
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => void testSavedKey(provider)}
                      disabled={busyOnRows}
                    >
                      {rowBusy === provider ? '测试中…' : '测试'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="key-delete"
                      onClick={() => void deleteSavedKey(provider)}
                      disabled={busyOnRows}
                    >
                      {deleteBusy === provider ? '删除中…' : '删除'}
                    </Button>
                  </div>
                  {row ? (
                    <span className={statusClass(row)} role="status">
                      {row.text}
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>
      <RunningHubGuide open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  )
}
