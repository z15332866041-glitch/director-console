/** 卡片墙的纯逻辑：分页窗口、切片、页码列表。不碰 DOM，方便单测。 */

export type PageToken = number | 'gap'

export function pageCount(total: number, size: number): number {
  if (total <= 0 || size <= 0) return 1
  return Math.max(1, Math.ceil(total / size))
}

export function clampPage(page: number, pages: number): number {
  if (!Number.isFinite(page)) return 1
  return Math.min(Math.max(1, Math.trunc(page)), Math.max(1, pages))
}

export function pageSlice<T>(items: T[], page: number, size: number): T[] {
  const pages = pageCount(items.length, size)
  const cur = clampPage(page, pages)
  const start = (cur - 1) * size
  return items.slice(start, start + size)
}

/** 页码窗口：首页 + 末页 + 当前页 ±2，中间省略号。 */
export function pageTokens(page: number, pages: number): PageToken[] {
  const total = Math.max(1, pages)
  const cur = clampPage(page, total)
  const wanted: number[] = []
  for (let p = 1; p <= total; p++) {
    if (p === 1 || p === total || Math.abs(p - cur) <= 2) wanted.push(p)
  }
  const out: PageToken[] = []
  let last = 0
  for (const p of wanted) {
    if (last && p - last > 1) out.push('gap')
    out.push(p)
    last = p
  }
  return out
}
