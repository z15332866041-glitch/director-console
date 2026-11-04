/** 报告页统计与图表的纯逻辑：通过率、总时长、花费、环形图分段。无 DOM。 */
import type { DonutPart } from '../ui/charts'

export interface ReportSegmentLike {
  no: number
  durSec: number
  shots: number
}

export interface ReportApprovalLike {
  segmentNo: number
  verdict: string | null
  file: string | null
}

export interface ReportStats {
  segments: number
  shots: number
  totalSec: number
  passed: number
  rejected: number
  pending: number
  noClip: number
  passRate: number
  cost: number
  costUnit: string
}

/** 花费口径：把 cost.summary 的 { 单位: 金额 } 合并成一条主币种（取金额最大的单位）。 */
export function totalCost(totals: Record<string, number>): { amount: number; unit: string } {
  const entries = Object.entries(totals).filter(([, v]) => Number.isFinite(v))
  if (entries.length === 0) return { amount: 0, unit: '' }
  entries.sort((a, b) => b[1] - a[1])
  const top = entries[0]!
  const amount = Math.round(top[1] * 100) / 100
  return { amount, unit: top[0] }
}

export function computeReportStats(input: {
  segments: ReportSegmentLike[]
  approvals: ReportApprovalLike[]
  costTotals: Record<string, number>
}): ReportStats {
  const byNo = new Map<number, ReportApprovalLike>()
  for (const a of input.approvals) byNo.set(a.segmentNo, a)
  let passed = 0
  let rejected = 0
  let noClip = 0
  let totalSec = 0
  let shots = 0
  for (const seg of input.segments) {
    totalSec += Number.isFinite(seg.durSec) && seg.durSec > 0 ? seg.durSec : 0
    shots += seg.shots
    const approval = byNo.get(seg.no)
    if (!approval?.file) noClip += 1
    if (approval?.verdict === 'pass') passed += 1
    else if (approval?.verdict === 'reject') rejected += 1
  }
  const segments = input.segments.length
  const cost = totalCost(input.costTotals)
  return {
    segments,
    shots,
    totalSec: Math.round(totalSec * 10) / 10,
    passed,
    rejected,
    pending: segments - passed - rejected,
    noClip,
    passRate: segments > 0 ? Math.round((passed / segments) * 1000) / 10 : 0,
    cost: cost.amount,
    costUnit: cost.unit
  }
}

/** 每段时长柱状图：横轴段号、纵轴秒。 */
export function durationBars(segments: ReportSegmentLike[]): { values: number[]; labels: string[] } {
  return {
    values: segments.map((s) => (Number.isFinite(s.durSec) && s.durSec > 0 ? s.durSec : 0)),
    labels: segments.map((s) => String(s.no))
  }
}

/** 审批状态环形图：通过 / 驳回 / 待审（待审含还没出片的段）。 */
export function approvalParts(stats: ReportStats): DonutPart[] {
  return [
    { label: '通过', value: stats.passed, color: 'var(--ok)' },
    { label: '驳回', value: stats.rejected, color: 'var(--danger)' },
    { label: '待审', value: stats.pending, color: 'var(--wait-fg)' }
  ]
}

/** 一句人话结论，报告页顶部用。 */
export function reportHint(stats: ReportStats): string {
  if (stats.segments === 0) return '还没有分段：先到「分镜」页生成 15s 分段。'
  if (stats.noClip === stats.segments) return '还没有任何成片：到「生成」页出片后再审批。'
  if (stats.pending > 0) return `还有 ${stats.pending} 段没审批（其中 ${stats.noClip} 段缺成片）。`
  if (stats.rejected > 0) return `${stats.rejected} 段被驳回，需要在「生成」页重跑后再审。`
  return '全部段已通过，可以导出交付物了。'
}
