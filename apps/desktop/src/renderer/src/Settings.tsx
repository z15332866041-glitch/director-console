import { useEffect, useState } from 'react'
import type { KeyTestResult, Project, ProviderId, SecretInfo } from '@dc/contracts'
import { Button, Input, Select } from './ui/primitives'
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

const PROVIDER_NAME: Record<ProviderId, string> = {
  openai: 'OpenAI',
  agnes: 'Agnes',
  seedance: 'Seedance',
  runninghub: 'RunningHub',
  jimeng: '即梦'
}

const PROVIDER_ORDER: ProviderId[] = ['openai', 'agnes', 'runninghub', 'seedance', 'jimeng']

const TEXT_PROVIDERS: { id: ProviderId; name: string }[] = [
  { id: 'openai', name: 'OpenAI' },
  { id: 'agnes', name: 'Agnes' }
]

const IMAGE_MODEL = 'agnes-image-2.1-flash'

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
  const [llmHeaders, setLlmHeaders] = useState('{}')
  const [showHeaders, setShowHeaders] = useState(false)
  const [textKey, setTextKey] = useState('')
  const [showTextKey, setShowTextKey] = useState(false)
  const [llmStatus, setLlmStatus] = useState<InlineStatus | null>(null)
  const [llmSaving, setLlmSaving] = useState(false)
  const [llmTesting, setLlmTesting] = useState(false)

  const [imageKey, setImageKey] = useState('')
  const [showImageKey, setShowImageKey] = useState(false)
  const [imageStatus, setImageStatus] = useState<InlineStatus | null>(null)
  const [imageSaving, setImageSaving] = useState(false)
  const [imageTesting, setImageTesting] = useState(false)

  const [videoKey, setVideoKey] = useState('')
  const [showVideoKey, setShowVideoKey] = useState(false)
  const [videoStatus, setVideoStatus] = useState<InlineStatus | null>(null)
  const [videoSaving, setVideoSaving] = useState(false)
  const [videoTesting, setVideoTesting] = useState(false)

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
      const [keysResult, presetsResult, llmResult] = await Promise.all([
        window.dc.settings.listKeys(),
        window.dc.settings.llmPresets(),
        window.dc.settings.getLlm()
      ])
      if (!alive) return

      if (keysResult.ok) setKeys(keysResult.data)
      else setPageError(`${keysResult.error.code}: ${keysResult.error.message}`)

      const loadedPresets = presetsResult.ok ? presetsResult.data : []
      if (presetsResult.ok) setPresets(loadedPresets)

      if (llmResult.ok) {
        const config = llmResult.data
        setLlmProvider(config.provider)
        setLlmBaseUrl(config.baseUrl)
        setLlmModel(config.model)
        setLlmHeaders(JSON.stringify(config.headers ?? {}, null, 2))
        setShowHeaders(Object.keys(config.headers ?? {}).length > 0)
        setProxy((config as { proxy?: string }).proxy ?? '')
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
    setShowHeaders(Object.keys(preset.headers ?? {}).length > 0)
  }

  const parseHeaders = (): Record<string, string> | null => {
    let parsed: unknown
    try {
      parsed = JSON.parse(llmHeaders.trim() || '{}')
    } catch {
      setLlmStatus({ ok: false, text: '额外请求头需为 JSON 对象' })
      return null
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setLlmStatus({ ok: false, text: '额外请求头需为 JSON 对象' })
      return null
    }
    const headers: Record<string, string> = {}
    for (const [name, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof raw !== 'string') {
        setLlmStatus({ ok: false, text: `请求头「${name}」需为字符串` })
        return null
      }
      headers[name] = raw
    }
    return headers
  }

  const saveLlm = async (): Promise<void> => {
    const headers = parseHeaders()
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
      headers
    })
    setLlmSaving(false)
    if (result.ok) {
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

  const saveImageKey = async (): Promise<void> => {
    const key = imageKey.trim()
    if (key.length < 8) {
      setImageStatus({ ok: false, text: 'Key 至少 8 位' })
      return
    }
    setImageSaving(true)
    setImageStatus(null)
    const result = await window.dc.settings.setKey({ provider: 'agnes', key })
    setImageSaving(false)
    if (result.ok) {
      setImageKey('')
      setImageStatus({ ok: true, text: '已保存' })
      await refreshKeys()
    } else {
      setImageStatus(errorText(result.error.code, result.error.message))
    }
  }

  const testImageKey = async (): Promise<void> => {
    setImageTesting(true)
    setImageStatus(null)
    const result = await window.dc.settings.testKey({ provider: 'agnes' })
    setImageTesting(false)
    if (result.ok) setImageStatus(fromTestResult(result.data))
    else setImageStatus(errorText(result.error.code, result.error.message))
  }

  const saveVideoKey = async (): Promise<void> => {
    const key = videoKey.trim()
    if (key.length < 8) {
      setVideoStatus({ ok: false, text: 'Key 至少 8 位' })
      return
    }
    setVideoSaving(true)
    setVideoStatus(null)
    const result = await window.dc.settings.setKey({ provider: 'runninghub', key })
    setVideoSaving(false)
    if (result.ok) {
      setVideoKey('')
      setVideoStatus({ ok: true, text: '已保存' })
      await refreshKeys()
    } else {
      setVideoStatus(errorText(result.error.code, result.error.message))
    }
  }

  const testVideoKey = async (): Promise<void> => {
    setVideoTesting(true)
    setVideoStatus(null)
    const result = await window.dc.settings.testKey({ provider: 'runninghub' })
    setVideoTesting(false)
    if (result.ok) setVideoStatus(fromTestResult(result.data))
    else setVideoStatus(errorText(result.error.code, result.error.message))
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

  return (
    <div className="settings-page">
      <h1 className="settings-title">设置</h1>

      {pageError ? (
        <p className="notice notice-warn" role="alert">
          {pageError}
        </p>
      ) : null}

      <section className="settings-block" aria-labelledby="settings-llm-title">
        <h2 id="settings-llm-title">文本模型</h2>

        <div className="settings-rows">
          <div className="settings-row">
            <label className="settings-label" htmlFor="llm-provider">
              供应商
            </label>
            <div className="settings-control">
              <Select
                id="llm-provider"
                value={llmProvider}
                onChange={(e) => {
                  setLlmProvider(e.target.value as ProviderId)
                  setLlmStatus(null)
                }}
              >
                {TEXT_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </div>
          </div>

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
                placeholder="https://api.agnes-ai.cn/v1"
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
                placeholder="例如 gpt-4o-mini"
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
                <button type="button" className="settings-link" onClick={() => setShowHeaders(false)}>
                  收起
                </button>
              </div>
            </div>
          ) : (
            <div className="settings-row">
              <span />
              <div className="settings-control">
                <button type="button" className="settings-link" onClick={() => setShowHeaders(true)}>
                  自定义请求头（仅少数网关需要）
                </button>
              </div>
            </div>
          )}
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
            <span className="settings-label">供应商</span>
            <div className="settings-control">
              <span className="settings-value">Agnes</span>
            </div>
          </div>

          <div className="settings-row">
            <span className="settings-label">模型</span>
            <div className="settings-control">
              <span className="settings-value">{IMAGE_MODEL}</span>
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
                placeholder={keyPlaceholder('agnes')}
                visible={showImageKey}
                onChange={(value) => {
                  setImageKey(value)
                  setImageStatus(null)
                }}
                onToggle={() => setShowImageKey((value) => !value)}
              />
            </div>
          </div>
        </div>

        <footer className="settings-actions">
          <Button
            type="button"
            variant="ghost"
            onClick={() => void testImageKey()}
            disabled={imageTesting || imageSaving}
          >
            {imageTesting ? '测试中…' : '测试连通性'}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void saveImageKey()}
            disabled={imageSaving || imageTesting || imageKey.trim().length < 8}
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

        <div className="settings-rows">
          <div className="settings-row">
            <span className="settings-label">供应商</span>
            <div className="settings-control">
              <span className="settings-value">RunningHub</span>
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
                placeholder={keyPlaceholder('runninghub')}
                visible={showVideoKey}
                onChange={(value) => {
                  setVideoKey(value)
                  setVideoStatus(null)
                }}
                onToggle={() => setShowVideoKey((value) => !value)}
              />
            </div>
          </div>
        </div>

        <footer className="settings-actions">
          <Button
            type="button"
            variant="ghost"
            onClick={() => void testVideoKey()}
            disabled={videoTesting || videoSaving}
          >
            {videoTesting ? '测试中…' : '测试连通性'}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void saveVideoKey()}
            disabled={videoSaving || videoTesting || videoKey.trim().length < 8}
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
                  <span className="key-name">{PROVIDER_NAME[provider]}</span>
                  <span className="key-tail">****{info.tail4}</span>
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
    </div>
  )
}
