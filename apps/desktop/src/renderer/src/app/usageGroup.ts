/** 用量页的行合并规则：音色设计按「同角色 + 同一分钟」并成一行。 */

export interface UsageLike {
  id: string
  at: string
  kind: string
  provider: string | null
  model: string | null
  refId: string | null
  costAmount: number
  costUnit: string | null
  promptTokens: number
  completionTokens: number
  episodeId: string | null
  meta?: Record<string, unknown> | null
}

export interface UsageRow<T extends UsageLike> {
  entry: T
  /** 合并了多少条原始记录；>1 时表格显示「N 条 ×M 次」 */
  mergedRows: number
  /** 合并后的数量（音色设计 = 候选条数） */
  count: number
  /** 合并后的成本 */
  cost: number
}

function voiceCount(entry: UsageLike): number {
  const n = Number((entry.meta as { count?: number } | null)?.count ?? 1)
  return Number.isFinite(n) && n > 0 ? n : 1
}

/**
 * 只合并 voice：同一角色、同一供应商、同一分钟内的多次「音色设计」算一批。
 * 其它类型原样保留，顺序不变。
 */
export function groupUsageRows<T extends UsageLike>(entries: T[]): UsageRow<T>[] {
  const rows: UsageRow<T>[] = []
  const voiceIndex = new Map<string, number>()

  for (const entry of entries) {
    if (entry.kind !== 'voice') {
      rows.push({ entry, mergedRows: 1, count: 1, cost: Number(entry.costAmount) || 0 })
      continue
    }
    const minute = (entry.at ?? '').slice(0, 16)
    const key = `${entry.refId ?? ''}|${entry.provider ?? ''}|${minute}`
    const existing = voiceIndex.get(key)
    if (existing !== undefined) {
      const row = rows[existing]!
      row.mergedRows += 1
      row.count += voiceCount(entry)
      row.cost += Number(entry.costAmount) || 0
      continue
    }
    voiceIndex.set(key, rows.length)
    rows.push({ entry, mergedRows: 1, count: voiceCount(entry), cost: Number(entry.costAmount) || 0 })
  }
  return rows
}
