/** 审批视频墙的纯逻辑：筛选、统计、键盘选卡。无 DOM。 */
import type { SegmentCard } from './generateWall'

export type ApprovalFilter = 'pending' | 'all' | 'pass' | 'reject' | 'noclip'

export const APPROVAL_FILTERS: { key: ApprovalFilter; label: string }[] = [
  { key: 'pending', label: '待审' },
  { key: 'all', label: '全部' },
  { key: 'pass', label: '已通过' },
  { key: 'reject', label: '已驳回' },
  { key: 'noclip', label: '缺成片' }
]

export function isPending(card: SegmentCard): boolean {
  return card.verdict !== 'pass' && card.verdict !== 'reject'
}

export function filterApprovals(cards: SegmentCard[], filter: ApprovalFilter): SegmentCard[] {
  if (filter === 'all') return cards
  if (filter === 'pass') return cards.filter((c) => c.verdict === 'pass')
  if (filter === 'reject') return cards.filter((c) => c.verdict === 'reject')
  if (filter === 'noclip') return cards.filter((c) => !c.file)
  return cards.filter(isPending)
}

export interface ApprovalStats {
  total: number
  passed: number
  rejected: number
  pending: number
  noClip: number
  passRate: number
}

export function approvalStats(cards: SegmentCard[]): ApprovalStats {
  const passed = cards.filter((c) => c.verdict === 'pass').length
  const rejected = cards.filter((c) => c.verdict === 'reject').length
  return {
    total: cards.length,
    passed,
    rejected,
    pending: cards.length - passed - rejected,
    noClip: cards.filter((c) => !c.file).length,
    passRate: cards.length > 0 ? Math.round((passed / cards.length) * 1000) / 10 : 0
  }
}

/** J/K 选卡：到头就停住，不循环（避免误触回到第一张）。 */
export function stepIndex(current: number, delta: number, length: number): number {
  if (length <= 0) return -1
  if (current < 0) return delta >= 0 ? 0 : length - 1
  return Math.min(length - 1, Math.max(0, current + delta))
}

/** 快捷键归一：只认 J/K/A/R（大小写和中文输入法外的按键都收）。 */
export function shortcutOf(key: string): 'next' | 'prev' | 'pass' | 'reject' | null {
  const k = key.toLowerCase()
  if (k === 'j') return 'next'
  if (k === 'k') return 'prev'
  if (k === 'a') return 'pass'
  if (k === 'r') return 'reject'
  return null
}

/** 输入框/文本域里按键不算快捷键。 */
export function isTypingTarget(tagName: string, isContentEditable = false): boolean {
  const tag = tagName.toLowerCase()
  return tag === 'input' || tag === 'textarea' || tag === 'select' || isContentEditable
}
