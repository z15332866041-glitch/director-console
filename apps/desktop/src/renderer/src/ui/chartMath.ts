/** 图表纯计算：柱状图刻度、环形图弧长、百分比文案。不碰 DOM，方便单测。 */

export function safeNumber(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0
}

/** 坐标上限取 1/2/5 × 10^n，向上取整，保证刻度好看。 */
export function niceMax(values: number[]): number {
  const max = values.reduce((m, v) => Math.max(m, safeNumber(v)), 0)
  if (max <= 0) return 1
  const pow = Math.pow(10, Math.floor(Math.log10(max)))
  const n = max / pow
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10
  return Number((step * pow).toFixed(6))
}

/** 柱高：0 值给 0，非 0 至少 minVisible，避免细柱看不见。 */
export function barHeight(value: number, max: number, innerHeight: number, minVisible = 2): number {
  const v = safeNumber(value)
  const m = safeNumber(max) || 1
  const inner = Math.max(0, innerHeight)
  if (v <= 0 || inner <= 0) return 0
  return Math.max(Math.min(minVisible, inner), Math.round((v / m) * inner * 100) / 100)
}

export interface DonutArc {
  length: number
  offset: number
  percent: number
}

export interface DonutPart {
  label: string
  value: number
  color: string
}

/** 环形图每段的 dasharray 长度与 dashoffset（周长按 2πr 传入）。 */
export function donutArcs(values: number[], circumference: number): DonutArc[] {
  const total = values.reduce((sum, v) => sum + safeNumber(v), 0)
  const c = safeNumber(circumference)
  let acc = 0
  return values.map((v) => {
    const value = safeNumber(v)
    const length = total > 0 ? (value / total) * c : 0
    const arc = { length, offset: -acc, percent: total > 0 ? Math.round((value / total) * 1000) / 10 : 0 }
    acc += length
    return arc
  })
}

/** 百分比文案：整数不带小数点，小数保留一位。 */
export function formatPct(value: number): string {
  const v = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0
  const rounded = Math.round(v * 10) / 10
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`
}

/** 花费/积分：整数原样，小数保留两位，空值给 —。 */
export function formatAmount(value: number, unit?: string | null): string {
  if (!Number.isFinite(value) || value <= 0) return unit ? `0 ${unit}` : '0'
  const amount = Number.isInteger(value) ? String(value) : value.toFixed(2)
  return unit ? `${amount} ${unit}` : amount
}

/** 时长秒数（报告/审批卡片共用）：0 或非法给 —。 */
export function formatSec(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

/** 柱状图横轴标签抽样：段数多时只显示每 n 段，避免糊成一片。 */
export function labelStep(count: number, maxLabels = 12): number {
  if (count <= maxLabels) return 1
  return Math.ceil(count / maxLabels)
}
