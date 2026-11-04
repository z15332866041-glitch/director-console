import { useEffect, useState } from 'react'
import type { KeyTestResult, Project, ProviderId, SecretInfo } from '@dc/contracts'
import { Button, Input } from './ui/primitives'

const PROVIDERS: { id: ProviderId; name: string }[] = [
  { id: 'openai', name: 'OpenAI' },
  { id: 'agnes', name: 'Agnes' },
  { id: 'seedance', name: '字节 Seedance' },
  { id: 'runninghub', name: 'RunningHub' },
  { id: 'jimeng', name: '即梦（后置）' }
]

export default function Settings({ project }: { project: Project | null }): React.JSX.Element {
  const [keys, setKeys] = useState<SecretInfo[]>([])
  const [provider, setProvider] = useState<ProviderId>('openai')
  const [value, setValue] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [vlmEnabled, setVlmEnabled] = useState(false)
  const [vlmCost, setVlmCost] = useState('0')
  const [llmProvider, setLlmProvider] = useState<ProviderId>('openai')
  const [llmBaseUrl, setLlmBaseUrl] = useState('')
  const [llmModel, setLlmModel] = useState('')
  const [llmHeaders, setLlmHeaders] = useState('{}')
  const [presets, setPresets] = useState<
    { id: string; label: string; provider: ProviderId; baseUrl: string; models: string[]; notes?: string; headers?: Record<string, string> }[]
  >([])
  const [presetId, setPresetId] = useState('custom')

  const load = async (): Promise<void> => {
    const r = await window.dc.settings.listKeys()
    if (r.ok) setKeys(r.data)
    else setMessage(`${r.error.code}: ${r.error.message}`)
  }

  useEffect(() => {
    void load()
    void window.dc.settings.llmPresets().then((r) => {
      if (r.ok) setPresets(r.data)
    })
    void window.dc.settings.getLlm().then((r) => {
      if (r.ok) {
        setLlmProvider(r.data.provider)
        setLlmBaseUrl(r.data.baseUrl)
        setLlmModel(r.data.model)
        setLlmHeaders(JSON.stringify(r.data.headers ?? {}, null, 2))
      }
    })
  }, [])

  const save = async (): Promise<void> => {
    setBusy(true)
    const r = await window.dc.settings.setKey({ provider, key: value })
    setBusy(false)
    if (r.ok) {
      setValue('')
      setMessage(`已保存 ${provider}：****${r.data.tail4}`)
      void load()
    } else {
      setMessage(`${r.error.code}: ${r.error.message}`)
    }
  }

  const del = async (id: ProviderId): Promise<void> => {
    const r = await window.dc.settings.deleteKey({ provider: id })
    if (r.ok) {
      setMessage(`已删除 ${id}`)
      void load()
    } else setMessage(`${r.error.code}: ${r.error.message}`)
  }

  const test = async (id: ProviderId): Promise<void> => {
    setBusy(true)
    const r = await window.dc.settings.testKey({ provider: id })
    setBusy(false)
    if (r.ok) {
      const t: KeyTestResult = r.data
      setMessage(`${t.ok ? '通过' : '未通过'}：${t.message}${t.latencyMs != null ? `（${t.latencyMs}ms）` : ''}`)
    } else setMessage(`${r.error.code}: ${r.error.message}`)
  }

  const saveVlm = async (): Promise<void> => {
    if (!project) {
      setMessage('请先在项目页打开项目')
      return
    }
    const projectPath = project.path
    const r = await window.dc.qc.setVlm({ projectPath, enabled: vlmEnabled, costPerCheck: Number(vlmCost) })
    setMessage(r.ok ? 'VLM 设置已保存' : `${r.error.code}: ${r.error.message}`)
  }

  const applyPreset = (id: string): void => {
    setPresetId(id)
    const p = presets.find((x) => x.id === id)
    if (!p) return
    setLlmProvider(p.provider)
    if (p.baseUrl) setLlmBaseUrl(p.baseUrl)
    if (p.models[0]) setLlmModel(p.models[0])
    setLlmHeaders(JSON.stringify(p.headers ?? {}, null, 2))
  }

  const saveLlm = async (): Promise<void> => {
    const headers: Record<string, string> = {}
    try {
      const parsed = JSON.parse(llmHeaders || '{}') as Record<string, unknown>
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v !== 'string') throw new Error(`请求头 ${k} 的值必须是字符串`)
        headers[k] = v
      }
    } catch (e) {
      setMessage(`请求头 JSON 不合法：${e instanceof Error ? e.message : String(e)}`)
      return
    }
    const r = await window.dc.settings.setLlm({
      provider: llmProvider,
      baseUrl: llmBaseUrl.trim(),
      model: llmModel.trim(),
      headers
    })
    setMessage(r.ok ? `Agent 模型已保存：${r.data.provider} / ${r.data.model}` : `${r.error.code}: ${r.error.message}`)
  }

  const pingEngine = async (): Promise<void> => {
    const r = await window.dc.engine.ping()
    if (r.ok) setMessage(`引擎正常：v${r.data.version}`)
    else setMessage(`${r.error.code}: ${r.error.message}`)
  }

  return (
    <section className="panel">
      <h2>Agent 模型（LLM）</h2>
      <p className="subtitle">
        内置 Agent 用的模型：Key 取下面「供应商密钥」里对应的一项；这里填接口地址与模型名。
      </p>
      <div className="row">
        <select value={presetId} onChange={(e) => applyPreset(e.target.value)}>
          <option value="custom">选择预设…</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <select value={llmProvider} onChange={(e) => setLlmProvider(e.target.value as ProviderId)}>
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <Input
          placeholder="baseUrl，如 https://api.agnes-ai.cn/v1"
          value={llmBaseUrl}
          onChange={(e) => setLlmBaseUrl(e.target.value)}
        />
        <Input
          placeholder="model，如 gpt-4o-mini"
          value={llmModel}
          onChange={(e) => setLlmModel(e.target.value)}
          list="llm-models"
        />
        <datalist id="llm-models">
          {(presets.find((p) => p.id === presetId)?.models ?? []).map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        <Button type="button" onClick={() => void saveLlm()}>
          保存 Agent 模型
        </Button>
      </div>
      <p className="muted">额外请求头（JSON，可留空；需要网关特殊头时填，如 x-api-key: xxx）</p>
      {presets.find((p) => p.id === presetId)?.notes ? (
        <p className="muted">{presets.find((p) => p.id === presetId)!.notes}</p>
      ) : null}
      <textarea
        className="prompt-editor"
        rows={4}
        value={llmHeaders}
        onChange={(e) => setLlmHeaders(e.target.value)}
      />

      <h2 style={{ marginTop: 24 }}>供应商密钥</h2>
      <p className="subtitle">密钥用系统 DPAPI 加密存储，界面只显示尾 4 位，不会进入日志或导出包。</p>

      <div className="row">
        <select value={provider} onChange={(e) => setProvider(e.target.value as ProviderId)}>
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          type="password"
          placeholder="粘贴 API Key"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button type="button" disabled={busy || value.trim().length < 8} onClick={() => void save()}>
          保存
        </button>
      </div>

      <div className="row">
        <Button type="button" variant="ghost" onClick={() => void pingEngine()}>
          引擎自检（Python sidecar）
        </Button>
      </div>

      <div className="panel-inner" style={{ marginTop: 12 }}>
        <h3>VLM 抽检</h3>
        <label>
          <input type="checkbox" checked={vlmEnabled} onChange={(e) => setVlmEnabled(e.target.checked)} /> 启用
        </label>
        <div className="row">
          <Input value={vlmCost} onChange={(e) => setVlmCost(e.target.value)} style={{ maxWidth: 120 }} />
          <Button type="button" variant="ghost" onClick={() => void saveVlm()}>
            保存
          </Button>
        </div>
        <p className="muted">按次计费；真实图像理解待 LLM 供应商确认。</p>
      </div>

      <table className="keys">
        <thead>
          <tr>
            <th>供应商</th>
            <th>Key</th>
            <th>更新时间</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          {keys.length === 0 ? (
            <tr>
              <td colSpan={4} className="muted">
                尚未保存任何密钥
              </td>
            </tr>
          ) : (
            keys.map((k) => (
              <tr key={k.provider}>
                <td>{k.provider}</td>
                <td>****{k.tail4}</td>
                <td>{k.updatedAt.slice(0, 19).replace('T', ' ')}</td>
                <td>
                  <button type="button" onClick={() => void test(k.provider)}>
                    测试
                  </button>
                  <button type="button" onClick={() => void del(k.provider)}>
                    删除
                  </button>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>

      {message ? <p className="notice">{message}</p> : null}
    </section>
  )
}
