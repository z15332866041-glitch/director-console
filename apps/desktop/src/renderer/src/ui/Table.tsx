import React from 'react'
import type { ReactNode } from 'react'

export interface Column<T> {
  key: string
  title: string
  width?: number
  render?: (row: T) => ReactNode
}

export function Table<T>({
  columns,
  rows,
  rowKey,
  onRowClick,
  virtual = false,
  emptyText = '暂无数据'
}: {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  onRowClick?: (row: T) => void
  /** 虚拟滚动在 015 实现；当前仅声明 */
  virtual?: boolean
  emptyText?: string
}): React.JSX.Element {
  return (
    <div className="table-wrap" data-virtual={virtual ? 'pending' : 'off'}>
      <table className="table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} style={c.width ? { width: c.width } : undefined}>
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="muted">
                {emptyText}
              </td>
            </tr>
          ) : (
            rows.map((row) => (
              <tr
                key={rowKey(row)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={onRowClick ? 'clickable' : undefined}
              >
                {columns.map((c) => (
                  <td key={c.key}>{c.render ? c.render(row) : String((row as Record<string, unknown>)[c.key] ?? '')}</td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}


export function visibleRange(
  scroll: number,
  rowHeight: number,
  height: number,
  overscan: number,
  count: number
): { start: number; end: number } {
  const visible = Math.ceil(height / rowHeight) + overscan * 2
  const start = Math.min(Math.max(0, Math.floor(scroll / rowHeight) - overscan), Math.max(0, count - visible))
  return { start, end: Math.min(count, start + visible) }
}

export function VirtualList<T>({
  items,
  rowHeight = 36,
  height = 460,
  overscan = 6,
  render
}: {
  items: T[]
  rowHeight?: number
  height?: number
  overscan?: number
  render: (item: T, index: number) => React.ReactNode
}): React.JSX.Element {
  const [scroll, setScroll] = React.useState(0)
  const { start, end } = visibleRange(scroll, rowHeight, height, overscan, items.length)
  const slice = items.slice(start, end)
  return (
    <div className="virtual" style={{ height, overflow: 'auto' }} onScroll={(e) => setScroll(e.currentTarget.scrollTop)}>
      <div style={{ height: items.length * rowHeight, position: 'relative' }}>
        <div style={{ transform: `translateY(${start * rowHeight}px)` }}>
          {slice.map((item, i) => (
            <div key={start + i} style={{ height: rowHeight }}>
              {render(item, start + i)}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
