import type { ReactNode } from 'react'
import { barHeight, donutArcs, formatAmount, formatPct, labelStep, niceMax } from './chartMath'
import type { DonutPart } from './chartMath'

export type { DonutPart } from './chartMath'
export { barHeight, donutArcs, formatAmount, formatPct, formatSec, labelStep, niceMax } from './chartMath'

/** 统计卡：大数字 + 单位 + 一句补充。报告/用量/首页共用。 */
export function Stat({
  label,
  value,
  sub,
  tone
}: {
  label: string
  value: ReactNode
  sub?: ReactNode
  tone?: 'ok' | 'warn' | 'bad'
}): React.JSX.Element {
  return (
    <div className={tone ? `stat stat-${tone}` : 'stat'}>
      <div className="k">{label}</div>
      <div className="v">{value}</div>
      {sub ? <div className="s">{sub}</div> : null}
    </div>
  )
}

/** SVG 柱状图：每段一根柱，横轴抽样标号，柱顶 title 显示精确值。 */
export function BarChart({
  values,
  labels,
  height = 150,
  unit = '',
  emptyText = '暂无数据',
  ariaLabel = '柱状图'
}: {
  values: number[]
  labels?: string[]
  height?: number
  unit?: string
  emptyText?: string
  ariaLabel?: string
}): React.JSX.Element {
  if (values.length === 0) return <p className="inline-note">{emptyText}</p>
  const max = niceMax(values)
  const padL = 36
  const padR = 8
  const padT = 10
  const padB = 20
  const width = 720
  const innerW = width - padL - padR
  const innerH = Math.max(20, height - padT - padB)
  const slot = innerW / values.length
  const barW = Math.max(2, Math.min(values.length <= 3 ? 48 : 18, slot * 0.62))
  const step = labelStep(values.length)
  const ticks = [0, 0.5, 1]

  return (
    <svg className="chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel}>
      {ticks.map((t) => {
        const y = padT + innerH * (1 - t)
        const tickValue = max * t
        return (
          <g key={t}>
            <line className="chart-grid" x1={padL} x2={width - padR} y1={y} y2={y} />
            <text className="chart-tick" x={padL - 6} y={y + 3} textAnchor="end">
              {Number.isInteger(tickValue) ? tickValue : tickValue.toFixed(1)}
            </text>
          </g>
        )
      })}
      {values.map((value, i) => {
        const h = barHeight(value, max, innerH)
        const x = padL + slot * i + (slot - barW) / 2
        const y = padT + innerH - h
        const label = labels?.[i] ?? String(i + 1)
        const showLabel = i % step === 0 || i === values.length - 1
        return (
          <g key={`${label}-${i}`}>
            <rect
              className={value > 0 ? 'chart-bar' : 'chart-bar is-empty'}
              x={x}
              y={y}
              width={barW}
              height={Math.max(h, value > 0 ? 2 : 1)}
              rx={Math.min(3, barW / 2)}
            >
              <title>{`${label}：${formatAmount(value, unit)}`}</title>
            </rect>
            {showLabel ? (
              <text className="chart-label" x={x + barW / 2} y={height - 6} textAnchor="middle">
                {label}
              </text>
            ) : null}
          </g>
        )
      })}
    </svg>
  )
}

/** UTF-8 安全的环形图：stroke-dasharray 切弧，中心可放主数字。 */
export function Donut({
  parts,
  size = 150,
  thickness = 14,
  center,
  sub,
  legend = true,
  ariaLabel = '环形图'
}: {
  parts: DonutPart[]
  size?: number
  thickness?: number
  center?: string
  sub?: string
  legend?: boolean
  ariaLabel?: string
}): React.JSX.Element {
  const radius = 42
  const circumference = 2 * Math.PI * radius
  const arcs = donutArcs(
    parts.map((p) => p.value),
    circumference
  )
  const total = parts.reduce((s, p) => s + (Number.isFinite(p.value) && p.value > 0 ? p.value : 0), 0)
  return (
    <div className="donut-wrap">
      <svg className="donut" viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={ariaLabel}>
        <circle cx={50} cy={50} r={radius} fill="none" stroke="var(--line)" strokeWidth={thickness} />
        {parts.map((part, i) => {
          const arc = arcs[i]
          if (!arc || arc.length <= 0) return null
          return (
            <circle
              key={part.label}
              cx={50}
              cy={50}
              r={radius}
              fill="none"
              stroke={part.color}
              strokeWidth={thickness}
              strokeDasharray={`${arc.length} ${circumference - arc.length}`}
              strokeDashoffset={arc.offset}
              transform="rotate(-90 50 50)"
            >
              <title>{`${part.label}：${formatAmount(part.value)}（${formatPct(arc.percent)}）`}</title>
            </circle>
          )
        })}
        {center ? (
          <text className="donut-center" x={50} y={sub ? 48 : 54} textAnchor="middle">
            {center}
          </text>
        ) : null}
        {sub ? (
          <text className="donut-sub" x={50} y={center ? 62 : 54} textAnchor="middle">
            {sub}
          </text>
        ) : null}
      </svg>
      {legend ? (
        <div className="legend">
          {parts.map((part) => {
            const pct = total > 0 ? ((Number.isFinite(part.value) && part.value > 0 ? part.value : 0) / total) * 100 : 0
            return (
              <span key={part.label} className="legend-item" title={`${part.label}：${formatAmount(part.value)}`}>
                <i className="sw" style={{ background: part.color }} />
                {part.label}
                <b className="num">{formatAmount(part.value)}</b>
                <span className="pct">{formatPct(pct)}</span>
              </span>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

/** 音色卡上的模拟波形：纯 CSS 柱，高度由调用方给的 0–1 数组决定。 */
export function Waveform({
  bars,
  tone = 'normal',
  ariaLabel = '音色波形'
}: {
  bars: number[]
  tone?: 'normal' | 'bad' | 'muted'
  ariaLabel?: string
}): React.JSX.Element {
  return (
    <div className={`wave wave-${tone}`} role="img" aria-label={ariaLabel}>
      {bars.map((h, i) => (
        <i key={i} style={{ height: `${Math.max(8, Math.min(100, Math.round(h * 100)))}%` }} />
      ))}
    </div>
  )
}

/** 图例（报告页给柱状图配一句话统计时用）。 */
export function ChartsRow({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="charts">{children}</div>
}
