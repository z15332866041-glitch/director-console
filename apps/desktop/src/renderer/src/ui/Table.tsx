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
