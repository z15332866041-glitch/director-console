import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'
import { BarChart, ChartsRow, Donut, Stat } from '../ui/charts'
import { formatAmount, formatPct, formatSec } from '../ui/charts'
import { approvalParts, computeReportStats, durationBars, reportHint } from './reportStats'
import type { ReportApprovalLike, ReportSegmentLike } from './reportStats'
import { useEpisode } from './EpisodeContext'
import { episodeNoLabel } from './episodeStore'

interface StoryboardSegment {
  no: number
  timing: { actualSec: number }
  shots: unknown[]
}

export function ReportPage({ project }: { project: Project | null }): React.JSX.Element {
  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const epScope = episodeId ? { episodeId } : {}
  const [md, setMd] = useState<string | null>(null)
  const [segments, setSegments] = useState<ReportSegmentLike[]>([])
  const [approvals, setApprovals] = useState<ReportApprovalLike[]>([])
  const [costTotals, setCostTotals] = useState<Record<string, number>>({})
  const [costSource, setCostSource] = useState<'generation' | 'usage' | 'none'>('none')
  const [busy, setBusy] = useState(false)

  const reqIdRef = useRef(0)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const reqId = ++reqIdRef.current
    const [r, sb, ap, cost, usage] = await Promise.all([
      window.dc.report.get({ projectPath, ...epScope }),
      window.dc.storyboard.get({ projectPath, ...epScope }),
      window.dc.approval.list({ projectPath, ...epScope }),
      window.dc.cost.summary({ projectPath, ...epScope }),
      window.dc.usage.list({ projectPath, ...epScope })
    ])
    if (reqId !== reqIdRef.current) return
    if (r.ok) setMd(r.data.md)
    if (sb.ok) {
      setSegments(
        (sb.data.segments as unknown as StoryboardSegment[]).map((s) => ({
          no: s.no,
          durSec: Number(s.timing?.actualSec) || 0,
          shots: Array.isArray(s.shots) ? s.shots.length : 0
        }))
      )
    }
    if (ap.ok) setApprovals(ap.data as unknown as ReportApprovalLike[])
    // 花费优先取 generation.cost；主进程还没回写时退到用量日志的金额
    const genTotals = cost.ok ? cost.data.totals : {}
    const genSum = Object.values(genTotals).reduce((sum, v) => sum + (Number.isFinite(v) ? v : 0), 0)
    if (genSum > 0) {
      setCostTotals(genTotals)
      setCostSource('generation')
      return
    }
    const usageEntries = usage.ok ? (usage.data as unknown as { costAmount: number; costUnit: string | null }[]) : []
    const usageSum = usageEntries.reduce((sum, e) => sum + (Number.isFinite(e.costAmount) ? e.costAmount : 0), 0)
    if (usageSum > 0) {
      const unit = usageEntries.find((e) => e.costUnit)?.costUnit ?? '积分'
      setCostTotals({ [unit]: Math.round(usageSum * 100) / 100 })
      setCostSource('usage')
      return
    }
    setCostTotals(genTotals)
    setCostSource('none')
  }

  useEffect(() => {
    void load()
    return () => {
      reqIdRef.current++
    }
  }, [projectPath, episodeId])

  const stats = useMemo(
    () => computeReportStats({ segments, approvals, costTotals }),
    [segments, approvals, costTotals]
  )
  const bars = useMemo(() => durationBars(segments), [segments])
  const parts = useMemo(() => approvalParts(stats), [stats])
  const verdictOf = useMemo(() => new Map(approvals.map((a) => [a.segmentNo, a])), [approvals])

  const exportDeliverables = async (): Promise<void> => {
    if (!projectPath) return
    setBusy(true)
    const r = await window.dc.export.deliverables({ projectPath })
    setBusy(false)
    if (r.ok) toast.ok(`已导出 ${r.data.files.length} 个文件到 交付/`)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generate = async (): Promise<void> => {
    if (!projectPath) return
    setBusy(true)
    const r = await window.dc.report.generate({ projectPath, ...epScope })
    setBusy(false)
    if (r.ok) {
      toast.ok(`报告已生成：${r.data.counts.segments ?? 0} 段 / ${r.data.counts.shots ?? 0} 镜`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>报告</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <>
      <section className="panel">
        <h2>
          生产报告
          {scope.currentEpisode ? (
            <span className="report-episode">
              第 {episodeNoLabel(scope.currentEpisode.no)} 集 · {scope.currentEpisode.title}
            </span>
          ) : null}
        </h2>
        <div className="row row-tight">
          <Button type="button" onClick={() => void generate()} disabled={busy}>
            {busy ? '生成中…' : '生成报告'}
          </Button>
          <Button type="button" variant="ghost" onClick={() => void exportDeliverables()} disabled={busy}>
            导出交付物
          </Button>
          <span className="muted small">{reportHint(stats)}</span>
        </div>

        <div className="stat-grid">
          <Stat label="分段" value={stats.segments} sub={`${stats.shots} 个镜头`} />
          <Stat
            label="通过率"
            value={formatPct(stats.passRate)}
            sub={`通过 ${stats.passed} · 驳回 ${stats.rejected} · 待审 ${stats.pending}`}
            tone={stats.passRate >= 95 ? 'ok' : stats.passRate > 0 && stats.passRate < 60 ? 'bad' : undefined}
          />
          <Stat label="总时长" value={formatSec(stats.totalSec)} sub={`平均 ${formatSec(stats.segments ? stats.totalSec / stats.segments : 0)} / 段`} />
          <Stat
            label="花费"
            value={formatAmount(stats.cost, stats.costUnit || null)}
            sub={
              costSource === 'generation'
                ? '来自 generation 成本记录'
                : costSource === 'usage'
                  ? '来自用量日志金额'
                  : '还没有成本记录'
            }
          />
        </div>

        <ChartsRow>
          <div className="chart-card">
            <div className="chart-head">
              <span className="t">每段时长</span>
              <span className="m">共 {stats.segments} 段 · 秒</span>
            </div>
            <BarChart values={bars.values} labels={bars.labels} unit="s" height={170} ariaLabel="每段时长柱状图" />
          </div>
          <div className="chart-card">
            <div className="chart-head">
              <span className="t">审批状态占比</span>
              <span className="m">{stats.totalSec > 0 ? `总时长 ${formatSec(stats.totalSec)}` : '暂无成片'}</span>
            </div>
            <Donut parts={parts} center={formatPct(stats.passRate)} sub="通过率" size={150} ariaLabel="审批状态环形图" />
          </div>
        </ChartsRow>

        {segments.length > 0 ? (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>段</th>
                  <th>时长</th>
                  <th>镜头</th>
                  <th>成片</th>
                  <th>审批</th>
                </tr>
              </thead>
              <tbody>
                {segments.map((seg) => {
                  const approval = verdictOf.get(seg.no)
                  const verdict = approval?.verdict ?? null
                  return (
                    <tr key={seg.no}>
                      <td>{seg.no}</td>
                      <td>{formatSec(seg.durSec)}</td>
                      <td className="muted">{seg.shots}</td>
                      <td className={approval?.file ? 'muted' : 'issue-warn'}>{approval?.file ? '有' : '缺'}</td>
                      <td>
                        {verdict === 'pass' ? (
                          <span className="tag tag-ok">通过</span>
                        ) : verdict === 'reject' ? (
                          <span className="tag tag-danger">驳回</span>
                        ) : (
                          <span className="tag">待审</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="panel report-panel">
        <h3>报告正文</h3>
        {md ? <pre className="report-pre">{md}</pre> : <EmptyState title="还没有报告" hint="点“生成报告”汇总当前集。" />}
      </section>
    </>
  )
}
