import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { BarChart, Donut, Stat } from '../ui/charts'
import type { DonutPart } from '../ui/charts'
import { formatAmount } from '../ui/charts'
import { useEpisode } from './EpisodeContext'
import { episodeNoLabel } from './episodeStore'
import { groupUsageRows } from './usageGroup'

interface Entry {
  id: string
  at: string
  kind: string
  episodeId: string | null
  provider: string | null
  model: string | null
  promptTokens: number
  completionTokens: number
  costAmount: number
  costUnit: string | null
  refId: string | null
  meta?: { durationSec?: number } | null
}

interface Summary {
  totals: { kind: string; count: number; promptTokens: number; completionTokens: number; cost: number }[]
  byProvider: { provider: string; count: number; cost: number }[]
}

const KIND_LABEL: Record<string, string> = { llm: 'LLM', image: '生图', video: '视频', voice: '音色设计' }

const PROVIDER_COLORS = ['var(--accent)', 'var(--ok)', 'var(--wait-fg)', 'var(--danger)', 'var(--muted)']

type ScopeMode = 'episode' | 'all'

export function UsagePage({ project }: { project: Project | null }): React.JSX.Element {
  const projectPath = project?.path ?? ''
  const episodeScope = useEpisode()
  const currentEpisodeId = episodeScope.currentEpisodeId ?? undefined
  const episodes = episodeScope.episodes
  const [entries, setEntries] = useState<Entry[]>([])
  const [kind, setKind] = useState<'' | 'llm' | 'image' | 'video' | 'voice'>('')
  const [summary, setSummary] = useState<Summary | null>(null)
  // 默认跟随当前集；「全剧」= 不传 episodeId，按全项目口径统计
  const [scopeMode, setScopeMode] = useState<ScopeMode>('episode')
  const episodeId = scopeMode === 'episode' ? currentEpisodeId : undefined
  const epLabel = episodeScope.currentEpisode
    ? `第 ${episodeNoLabel(episodeScope.currentEpisode.no)} 集`
    : '当前集'

  const reqIdRef = useRef(0)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const reqId = ++reqIdRef.current
    const epScope = episodeId ? { episodeId } : {}
    const [l, s] = await Promise.all([
      window.dc.usage.list({ projectPath, ...epScope, ...(kind ? { kind } : {}) }),
      window.dc.usage.summary({ projectPath, ...epScope })
    ])
    if (reqId !== reqIdRef.current) return
    if (l.ok) setEntries(l.data as unknown as Entry[])
    if (s.ok) setSummary(s.data)
  }

  useEffect(() => {
    void load()
    return () => {
      reqIdRef.current++
    }
  }, [projectPath, episodeId, kind])

  const displayRows = useMemo(() => groupUsageRows(entries), [entries])

  const totals = summary?.totals ?? []
  const byProvider = summary?.byProvider ?? []
  const totalCount = useMemo(() => totals.reduce((s, t) => s + t.count, 0), [totals])
  const totalCost = useMemo(() => totals.reduce((s, t) => s + t.cost, 0), [totals])
  const totalTokens = useMemo(
    () => totals.reduce((s, t) => s + t.promptTokens + t.completionTokens, 0),
    [totals]
  )
  const useCost = byProvider.length > 0 && byProvider.every((p) => p.cost > 0)
  const providerParts: DonutPart[] = byProvider.map((p, i) => ({
    label: p.provider,
    value: useCost ? p.cost : p.count,
    color: PROVIDER_COLORS[i % PROVIDER_COLORS.length] ?? 'var(--muted)'
  }))
  const kindBars = totals.map((t) => t.count)
  const kindLabels = totals.map((t) => KIND_LABEL[t.kind] ?? t.kind)
  // 全剧口径下把集号标出来：同一笔账知道是哪一集花的
  const showEpisodeCol = scopeMode === 'all'
  const episodeNoById = useMemo(() => new Map(episodes.map((e) => [e.id, e.no])), [episodes])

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
      <h2>
        用量台账
        <span className="report-episode">{scopeMode === 'episode' ? `${epLabel} · 本集用量` : '全剧用量'}</span>
      </h2>

      <div className="row row-tight">
        <Button
          type="button"
          variant={scopeMode === 'episode' ? 'primary' : 'ghost'}
          onClick={() => setScopeMode('episode')}
          disabled={!currentEpisodeId}
          title={currentEpisodeId ? `只看${epLabel}的账目` : '还没有集，先到剧本页导入'}
        >
          本集用量
        </Button>
        <Button type="button" variant={scopeMode === 'all' ? 'primary' : 'ghost'} onClick={() => setScopeMode('all')}>
          全剧
        </Button>
        <span className="muted small">
          {scopeMode === 'episode'
            ? '统计范围：当前集（切集后自动刷新）'
            : '统计范围：全项目（含历史/无集归属的账目）'}
        </span>
      </div>

      <div className="stat-grid">
        <Stat label="调用次数" value={totalCount} sub={`${totals.length} 种类型`} />
        <Stat label="Token 合计" value={totalTokens} sub="输入 + 输出" />
        <Stat label="成本合计" value={formatAmount(totalCost)} sub={totalCost > 0 ? '按日志金额累计' : '日志里没有金额记录'} />
        <Stat label="供应商" value={byProvider.length} sub={byProvider.map((p) => p.provider).slice(0, 3).join(' / ') || '—'} />
      </div>

      <div className="charts">
        <div className="chart-card">
          <div className="chart-head">
            <span className="t">按类型调用次数</span>
            <span className="m">共 {totalCount} 次</span>
          </div>
          <BarChart values={kindBars} labels={kindLabels} unit="次" height={150} ariaLabel="按类型调用次数柱状图" />
        </div>
        <div className="chart-card">
          <div className="chart-head">
            <span className="t">按供应商{useCost ? '成本' : '调用次数'}</span>
            <span className="m">{useCost ? formatAmount(totalCost) : `${totalCount} 次`}</span>
          </div>
          <Donut
            parts={providerParts}
            center={useCost ? formatAmount(totalCost) : String(totalCount)}
            sub={useCost ? '总成本' : '总次数'}
            size={150}
            ariaLabel="按供应商环形图"
          />
        </div>
      </div>

      <div className="row">
        <Select value={kind} onChange={(e) => setKind(e.target.value as '' | 'llm' | 'image' | 'video' | 'voice')}>
          <option value="">全部类型</option>
          <option value="llm">LLM</option>
          <option value="image">生图</option>
          <option value="video">视频</option>
          <option value="voice">音色设计</option>
        </Select>
        <Button type="button" variant="ghost" onClick={() => void load()}>
          刷新
        </Button>
        <span className="muted small">表格随类型筛选刷新；上面的图按当前范围汇总。</span>
      </div>

      {entries.length === 0 ? (
        <EmptyState
          title={scopeMode === 'episode' ? `${epLabel}还没有用量记录` : '还没有用量记录'}
          hint="跑一次结构化抽取、生图或生成后，这里会有记录；切到「全剧」可看全部集。"
        />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>时间</th>
                {showEpisodeCol ? <th>集</th> : null}
                <th>类型</th>
                <th>供应商</th>
                <th>模型</th>
                <th>数量 / token</th>
                <th>成本</th>
              </tr>
            </thead>
            <tbody>
              {displayRows.map((row) => {
                const e = row.entry
                return (
                <tr key={e.id}>
                  <td className="muted">{e.at.slice(0, 19).replace('T', ' ')}</td>
                  {showEpisodeCol ? (
                    <td>
                      {e.episodeId ? `第 ${episodeNoLabel(episodeNoById.get(e.episodeId) ?? 1)} 集` : '全项目'}
                    </td>
                  ) : null}
                  <td>{KIND_LABEL[e.kind] ?? e.kind}</td>
                  <td>{e.provider ?? '—'}</td>
                  <td>{e.model ?? '—'}</td>
                  <td>
                    {e.kind === 'image'
                      ? '1 张'
                      : e.kind === 'voice'
                        ? `${row.count} 条${row.mergedRows > 1 ? `（${row.mergedRows} 次合并）` : ''}`
                        : e.kind === 'video'
                          ? e.meta?.durationSec
                            ? `${Number(e.meta.durationSec).toFixed(1)}s`
                            : '—'
                          : `${e.promptTokens} / ${e.completionTokens}`}
                  </td>
                  <td>
                    {row.cost} {e.costUnit ?? ''}
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
