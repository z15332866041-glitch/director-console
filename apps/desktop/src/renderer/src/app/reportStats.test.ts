import { describe, expect, it } from 'vitest'
import { approvalParts, computeReportStats, durationBars, reportHint, totalCost } from './reportStats'
import type { ReportApprovalLike, ReportSegmentLike } from './reportStats'

const SEGMENTS: ReportSegmentLike[] = [
  { no: 1, durSec: 12, shots: 3 },
  { no: 2, durSec: 15, shots: 3 },
  { no: 3, durSec: 9.5, shots: 2 },
  { no: 4, durSec: 15, shots: 3 }
]

const APPROVALS: ReportApprovalLike[] = [
  { segmentNo: 1, verdict: 'pass', file: '生成/1.mp4' },
  { segmentNo: 2, verdict: 'reject', file: '生成/2.mp4' },
  { segmentNo: 3, verdict: null, file: '生成/3.mp4' },
  { segmentNo: 4, verdict: null, file: null }
]

describe('computeReportStats', () => {
  it('统计段数/镜头/总时长/通过率', () => {
    const s = computeReportStats({ segments: SEGMENTS, approvals: APPROVALS, costTotals: {} })
    expect(s.segments).toBe(4)
    expect(s.shots).toBe(11)
    expect(s.totalSec).toBe(51.5)
    expect(s.passed).toBe(1)
    expect(s.rejected).toBe(1)
    expect(s.pending).toBe(2)
    expect(s.noClip).toBe(1)
    expect(s.passRate).toBe(25)
  })

  it('花费取金额最大的单位', () => {
    const s = computeReportStats({
      segments: SEGMENTS,
      approvals: APPROVALS,
      costTotals: { 积分: 35.5, 元: 0 }
    })
    expect(s.cost).toBe(35.5)
    expect(s.costUnit).toBe('积分')
  })

  it('空项目不出现 NaN', () => {
    const s = computeReportStats({ segments: [], approvals: [], costTotals: {} })
    expect(s).toEqual({
      segments: 0,
      shots: 0,
      totalSec: 0,
      passed: 0,
      rejected: 0,
      pending: 0,
      noClip: 0,
      passRate: 0,
      cost: 0,
      costUnit: ''
    })
  })

  it('坏时长按 0 计', () => {
    const s = computeReportStats({
      segments: [
        { no: 1, durSec: Number.NaN, shots: 1 },
        { no: 2, durSec: -3, shots: 1 }
      ],
      approvals: [],
      costTotals: {}
    })
    expect(s.totalSec).toBe(0)
  })
})

describe('totalCost', () => {
  it('没有记录返回 0', () => {
    expect(totalCost({})).toEqual({ amount: 0, unit: '' })
  })

  it('保留两位小数', () => {
    expect(totalCost({ 积分: 1.23456 })).toEqual({ amount: 1.23, unit: '积分' })
  })
})

describe('durationBars / approvalParts / reportHint', () => {
  it('柱状图数据按段号对齐', () => {
    const { values, labels } = durationBars(SEGMENTS)
    expect(values).toEqual([12, 15, 9.5, 15])
    expect(labels).toEqual(['1', '2', '3', '4'])
  })

  it('环形图三段颜色用 tokens', () => {
    const stats = computeReportStats({ segments: SEGMENTS, approvals: APPROVALS, costTotals: {} })
    const parts = approvalParts(stats)
    expect(parts.map((p) => p.value)).toEqual([1, 1, 2])
    expect(parts.every((p) => p.color.startsWith('var(--'))).toBe(true)
  })

  it('顶部一句结论随状态变化', () => {
    expect(reportHint(computeReportStats({ segments: [], approvals: [], costTotals: {} }))).toContain('还没有分段')
    expect(reportHint(computeReportStats({ segments: SEGMENTS, approvals: APPROVALS, costTotals: {} }))).toContain('2 段没审批')
    const allPass = APPROVALS.map((a) => ({ ...a, verdict: 'pass', file: 'x.mp4' }))
    expect(reportHint(computeReportStats({ segments: SEGMENTS, approvals: allPass, costTotals: {} }))).toContain('全部段已通过')
  })
})
