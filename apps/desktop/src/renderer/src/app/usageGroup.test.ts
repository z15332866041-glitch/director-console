import { describe, expect, it } from 'vitest'
import { groupUsageRows } from './usageGroup'

const base = {
  provider: 'minimax',
  model: null,
  refId: '赵建飞',
  costAmount: 0,
  costUnit: '分',
  promptTokens: 0,
  completionTokens: 0,
  episodeId: null,
  meta: { count: 1 }
}

describe('groupUsageRows', () => {
  it('同一角色同一分钟的 3 次音色设计合并成一行 3 条', () => {
    const rows = groupUsageRows([
      { ...base, id: 'a', at: '2026-11-09T10:00:08', kind: 'voice' },
      { ...base, id: 'b', at: '2026-11-09T10:00:24', kind: 'voice' },
      { ...base, id: 'c', at: '2026-11-09T10:00:41', kind: 'voice' }
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]?.count).toBe(3)
    expect(rows[0]?.mergedRows).toBe(3)
  })

  it('不同角色/不同分钟不合并，其他类型原样', () => {
    const rows = groupUsageRows([
      { ...base, id: 'a', at: '2026-11-09T10:00:08', kind: 'voice' },
      { ...base, id: 'b', at: '2026-11-09T10:00:24', kind: 'voice', refId: '保安' },
      { ...base, id: 'c', at: '2026-11-09T10:08:01', kind: 'voice' },
      { ...base, id: 'd', at: '2026-11-09T10:09:01', kind: 'image', meta: null }
    ])
    expect(rows).toHaveLength(4)
    expect(rows[3]?.mergedRows).toBe(1)
  })

  it('成本与候选数按合并累加', () => {
    const rows = groupUsageRows([
      { ...base, id: 'a', at: '2026-11-09T10:00:08', kind: 'voice', meta: { count: 2 }, costAmount: 2 },
      { ...base, id: 'b', at: '2026-11-09T10:00:20', kind: 'voice', meta: { count: 1 }, costAmount: 1 }
    ])
    expect(rows[0]?.count).toBe(3)
    expect(rows[0]?.cost).toBe(3)
  })
})
