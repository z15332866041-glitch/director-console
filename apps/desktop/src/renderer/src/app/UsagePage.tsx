import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'

interface Entry {
  id: string
  at: string
  kind: string
  provider: string | null
  model: string | null
  promptTokens: number
  completionTokens: number
  costAmount: number
  costUnit: string | null
  refId: string | null
}

export function UsagePage({ project }: { project: Project | null }): React.JSX.Element {
  const [entries, setEntries] = useState<Entry[]>([])
  const [kind, setKind] = useState<'' | 'llm' | 'image' | 'video'>('')
  const [summary, setSummary] = useState<{
    totals: { kind: string; count: number; promptTokens: number; completionTokens: number; cost: number }[]
    byProvider: { provider: string; count: number; cost: number }[]
  } | null>(null)

  const load = async (): Promise<void> => {
    if (!project) return
    const [l, s] = await Promise.all([
      window.dc.usage.list({ projectPath: project.path, ...(kind ? { kind } : {}) }),
      window.dc.usage.summary({ projectPath: project.path })
    ])
    if (l.ok) setEntries(l.data)
    if (s.ok) setSummary(s.data)
  }

  useEffect(() => {
    void load()
  }, [project?.path, kind])

  if (!project) {
    return (
      <section className="panel">
        <h2>用量</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>用量台账</h2>
      <p className="subtitle">LLM token、生图、视频调用的可追溯记录；数据来自本机 usage_log。</p>

      <div className="extract-grid">
        {(summary?.totals ?? []).map((t) => (
          <div key={t.kind} className="panel-inner">
            <h3>{t.kind}</h3>
            <p>次数 {t.count}</p>
            <p>
              token {t.promptTokens} / {t.completionTokens}
            </p>
            <p>成本 {t.cost}</p>
          </div>
        ))}
      </div>

      <div className="row">
        <Select value={kind} onChange={(e) => setKind(e.target.value as '' | 'llm' | 'image' | 'video')}>
          <option value="">全部类型</option>
          <option value="llm">LLM</option>
          <option value="image">生图</option>
          <option value="video">视频</option>
        </Select>
        <Button type="button" variant="ghost" onClick={() => void load()}>
          刷新
        </Button>
      </div>

      {entries.length === 0 ? (
        <EmptyState title="还没有用量记录" hint="跑一次结构化抽取或生成后，这里会有记录。" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>时间</th>
              <th>类型</th>
              <th>供应商</th>
              <th>模型</th>
              <th>输入/输出 token</th>
              <th>成本</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="muted">{e.at.slice(0, 19).replace('T', ' ')}</td>
                <td>{e.kind}</td>
                <td>{e.provider ?? '—'}</td>
                <td>{e.model ?? '—'}</td>
                <td>
                  {e.promptTokens} / {e.completionTokens}
                </td>
                <td>
                  {e.costAmount} {e.costUnit ?? ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
