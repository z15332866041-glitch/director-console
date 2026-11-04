import { describe, expect, it } from 'vitest'
import { approvalStats, filterApprovals, isPending, isTypingTarget, shortcutOf, stepIndex } from './approvalWall'
import type { SegmentCard } from './generateWall'

const card = (no: number, verdict: string | null, file: string | null = `生成/段-${no}.mp4`): SegmentCard => ({
  no,
  durSec: 12,
  state: verdict === 'pass' ? 'ok' : verdict === 'reject' ? 'failed' : file ? 'waiting' : 'idle',
  version: 1,
  versionCount: 1,
  file,
  taskId: 't',
  errorCode: null,
  errorMessage: null,
  verdict,
  note: null
})

const CARDS: SegmentCard[] = [
  card(1, 'pass'),
  card(2, 'pass'),
  card(3, null),
  card(4, 'reject'),
  card(5, null, null),
  card(6, null)
]

describe('filterApprovals', () => {
  it('待审（通过/驳回之外都算）', () => {
    expect(filterApprovals(CARDS, 'pending').map((c) => c.no)).toEqual([3, 5, 6])
  })

  it('全部 / 已通过 / 已驳回', () => {
    expect(filterApprovals(CARDS, 'all')).toHaveLength(6)
    expect(filterApprovals(CARDS, 'pass').map((c) => c.no)).toEqual([1, 2])
    expect(filterApprovals(CARDS, 'reject').map((c) => c.no)).toEqual([4])
  })

  it('缺成片', () => {
    expect(filterApprovals(CARDS, 'noclip').map((c) => c.no)).toEqual([5])
  })
})

describe('approvalStats / isPending', () => {
  it('统计通过率与缺片数', () => {
    const s = approvalStats(CARDS)
    expect(s).toEqual({ total: 6, passed: 2, rejected: 1, pending: 3, noClip: 1, passRate: 33.3 })
    expect(approvalStats([]).passRate).toBe(0)
  })

  it('未裁决也算待审', () => {
    expect(isPending(card(7, null))).toBe(true)
    expect(isPending(card(8, 'pass'))).toBe(false)
  })
})

describe('stepIndex', () => {
  it('J/K 到边界停住', () => {
    expect(stepIndex(-1, 1, 3)).toBe(0)
    expect(stepIndex(0, 1, 3)).toBe(1)
    expect(stepIndex(2, 1, 3)).toBe(2)
    expect(stepIndex(0, -1, 3)).toBe(0)
    expect(stepIndex(-1, -1, 3)).toBe(2)
  })

  it('空列表返回 -1', () => {
    expect(stepIndex(0, 1, 0)).toBe(-1)
  })
})

describe('shortcutOf / isTypingTarget', () => {
  it('只认 J/K/A/R，大小写都行', () => {
    expect(shortcutOf('j')).toBe('next')
    expect(shortcutOf('K')).toBe('prev')
    expect(shortcutOf('a')).toBe('pass')
    expect(shortcutOf('R')).toBe('reject')
    expect(shortcutOf('x')).toBeNull()
    expect(shortcutOf('Escape')).toBeNull()
  })

  it('输入框里不触发快捷键', () => {
    expect(isTypingTarget('INPUT')).toBe(true)
    expect(isTypingTarget('textarea')).toBe(true)
    expect(isTypingTarget('div')).toBe(false)
    expect(isTypingTarget('div', true)).toBe(true)
  })
})
