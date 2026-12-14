import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { clampPage, pageCount, pageSlice, pageTokens } from './wall'
import { isTopOverlay, nextOverlayId, popOverlay, pushOverlay, shouldHandleEscape } from './modalKeys'

export function Chips<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: { key: T; label: string }[]
  onChange: (v: T) => void
}): React.JSX.Element {
  return (
    <div className="chips" role="tablist">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          role="tab"
          aria-selected={value === o.key}
          className={value === o.key ? 'chip on' : 'chip'}
          onClick={() => onChange(o.key)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Pager({
  page,
  total,
  size,
  sizes = [12, 20, 40],
  onPage,
  onSize
}: {
  page: number
  total: number
  size: number
  sizes?: number[]
  onPage: (p: number) => void
  onSize: (s: number) => void
}): React.JSX.Element {
  const pages = pageCount(total, size)
  const cur = clampPage(page, pages)
  return (
    <div className="pager">
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPage(cur - 1)} disabled={cur <= 1}>
        ‹
      </button>
      <div className="pages">
        {pageTokens(cur, pages).map((t, i) =>
          t === 'gap' ? (
            <span key={`gap-${i}`} className="page">
              …
            </span>
          ) : (
            <button key={t} type="button" className={t === cur ? 'page on num' : 'page num'} onClick={() => onPage(t)}>
              {t}
            </button>
          )
        )}
      </div>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => onPage(cur + 1)} disabled={cur >= pages}>
        ›
      </button>
      <select className="select" value={String(size)} onChange={(e) => onSize(Number(e.target.value))} aria-label="每页数量">
        {sizes.map((s) => (
          <option key={s} value={s}>
            每页 {s}
          </option>
        ))}
      </select>
      <span className="total num">
        第 {cur} / {pages} 页
      </span>
    </div>
  )
}

/** 右侧抽屉：贴边、可滚动正文、固定底部操作区。 */
export function Drawer({
  open,
  wide,
  title,
  badge,
  onClose,
  children,
  footer
}: {
  open: boolean
  /** 阶段树等横向内容多的抽屉加宽 */
  wide?: boolean
  title: string
  badge?: ReactNode
  onClose: () => void
  children?: ReactNode
  footer?: ReactNode
}): React.JSX.Element {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    const overlayId = pushOverlay(nextOverlayId('drawer'))
    const onKey = (e: KeyboardEvent): void => {
      if (shouldHandleEscape(e) && isTopOverlay(overlayId)) {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      popOverlay(overlayId)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <aside className={open ? (wide ? 'drawer open wide' : 'drawer open') : 'drawer'} aria-hidden={!open}>
      <div className="drawer-head">
        <strong>{title}</strong>
        {badge}
        <span style={{ flex: 1 }} />
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          关闭
        </button>
      </div>
      <div className="drawer-body">{children}</div>
      {footer ? <div className="drawer-foot">{footer}</div> : null}
    </aside>
  )
}

/** 只给页面拼装用的小工具：把筛选结果同时切页。 */
export function usePaged<T>(items: T[], page: number, size: number): { slice: T[]; pages: number; page: number } {
  const pages = pageCount(items.length, size)
  const cur = clampPage(page, pages)
  return { slice: pageSlice(items, cur, size), pages, page: cur }
}

export function useResetPage(deps: unknown[], setPage: (p: number) => void): void {
  useEffect(() => {
    setPage(1)
  }, deps)
}
