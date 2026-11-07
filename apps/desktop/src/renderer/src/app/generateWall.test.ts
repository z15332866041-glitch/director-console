import { describe, expect, it } from 'vitest'
import { buildSegmentCards, cardHint, filterSegmentCards, summarize } from './generateWall'
import type { GenTaskLike, SegmentLike } from './generateWall'

const segments: SegmentLike[] = Array.from({ length: 156 }, (_, i) => ({
  no: i + 1,
  timing: { actualSec: 4.3, contentSec: 3.8 }
}))

const task = (segmentNo: number, version: number, state: string, extra: Partial<GenTaskLike> = {}): GenTaskLike => ({
  id: `t-${segmentNo}-${version}`,
  segmentNo,
  version,
  state,
  file: state === 'done' ? `生成/段${segmentNo}/段${segmentNo}-V${version}.mp4` : null,
  errorCode: null,
  errorMessage: null,
  ...extra
})

describe('buildSegmentCards', () => {
  it('156 段全部建卡，没任务的段是「待生成」', () => {
    const cards = buildSegmentCards({ segments, tasks: [], approvals: [] })
    expect(cards).toHaveLength(156)
    expect(cards[0]).toMatchObject({ no: 1, state: 'idle', version: 0 })
    expect(summarize(cards)).toMatchObject({ total: 156, idle: 156 })
  })

  it('状态由最新版本任务 + 审批决定', () => {
    const tasks = [
      task(1, 1, 'done'),
      task(1, 2, 'running'),
      task(2, 1, 'failed', { errorCode: 'OOM', errorMessage: '显存不足' }),
      task(3, 1, 'done'),
      task(4, 1, 'done'),
      task(5, 1, 'failed')
    ]
    const cards = buildSegmentCards({
      segments: segments.slice(0, 6),
      tasks,
      approvals: [
        { segmentNo: 3, verdict: 'pass' },
        { segmentNo: 5, verdict: 'reject', note: '人物不一致' }
      ]
    })
    const byNo = new Map(cards.map((c) => [c.no, c]))
    expect(byNo.get(1)).toMatchObject({ state: 'running', version: 2, versionCount: 2 })
    expect(byNo.get(2)).toMatchObject({ state: 'failed', errorCode: 'OOM', errorMessage: '显存不足' })
    expect(byNo.get(3)).toMatchObject({ state: 'ok', verdict: 'pass' })
    expect(byNo.get(4)).toMatchObject({ state: 'waiting' })
    expect(byNo.get(5)).toMatchObject({ state: 'failed', verdict: 'reject', note: '人物不一致' })
    expect(byNo.get(6)).toMatchObject({ state: 'idle' })
  })

  it('取消后的任务显示「已中断」而不是失败', () => {
    const cards = buildSegmentCards({
      segments: segments.slice(0, 1),
      tasks: [task(1, 1, 'cancelled')],
      approvals: []
    })
    expect(cards[0]).toMatchObject({ state: 'cancelled' })
    expect(cardHint(cards[0]!)).toContain('已中断')
  })

  it('卡片带时长和终版文件', () => {
    const cards = buildSegmentCards({ segments: segments.slice(0, 1), tasks: [task(1, 3, 'done')], approvals: [] })
    expect(cards[0]?.durSec).toBeCloseTo(4.3)
    expect(cards[0]?.file).toBe('生成/段1/段1-V3.mp4')
    expect(cards[0]?.version).toBe(3)
  })
})

describe('filterSegmentCards', () => {
  const cards = buildSegmentCards({
    segments,
    tasks: [
      ...Array.from({ length: 80 }, (_, i) => task(i + 1, 1, 'done')),
      ...Array.from({ length: 30 }, (_, i) => task(i + 81, 1, 'failed', { errorCode: 'OOM' })),
      ...Array.from({ length: 20 }, (_, i) => task(i + 111, 1, 'running'))
    ],
    approvals: Array.from({ length: 40 }, (_, i) => ({ segmentNo: i + 1, verdict: 'pass' }))
  })

  it('按状态筛选', () => {
    expect(filterSegmentCards(cards, 'all', '')).toHaveLength(156)
    expect(filterSegmentCards(cards, 'failed', '')).toHaveLength(30)
    expect(filterSegmentCards(cards, 'running', '')).toHaveLength(20)
    expect(filterSegmentCards(cards, 'waiting', '')).toHaveLength(40)
    expect(filterSegmentCards(cards, 'idle', '')).toHaveLength(26)
    // 「成功」不是筛选项（已通过的段归在「全部」里）
    expect(cards.filter((c) => c.state === 'ok')).toHaveLength(40)
  })

  it('按段号搜索，可与状态叠加', () => {
    // 子串匹配：搜 37 会命中 37 和 137
    expect(filterSegmentCards(cards, 'all', '37').map((c) => c.no)).toEqual([37, 137])
    expect(filterSegmentCards(cards, 'all', '1').length).toBeGreaterThan(50)
    expect(filterSegmentCards(cards, 'failed', '8')).toHaveLength(11)
    expect(filterSegmentCards(cards, 'all', '').length).toBe(156)
  })
})

describe('cardHint', () => {
  it('失败优先展示原始原因，驳回展示驳回理由', () => {
    const cards = buildSegmentCards({
      segments: segments.slice(0, 3),
      tasks: [
        task(1, 1, 'failed', { errorCode: 'OOM', errorMessage: '显存不足（OOM）' }),
        task(2, 1, 'failed'),
        task(3, 1, 'done')
      ],
      approvals: [{ segmentNo: 2, verdict: 'reject', note: '人物不一致' }]
    })
    expect(cardHint(cards[0]!)).toBe('显存不足（OOM）')
    expect(cardHint(cards[1]!)).toBe('已驳回 · 人物不一致')
    expect(cardHint(cards[2]!)).toBe('出片待审批')
  })
})
