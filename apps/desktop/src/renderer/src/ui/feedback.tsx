import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { isTopOverlay, modalKeyAction, nextFocusIndex, nextOverlayId, popOverlay, pushOverlay } from './modalKeys'

export type ToastTone = 'info' | 'ok' | 'warn' | 'error'

export interface ToastItem {
  id: number
  tone: ToastTone
  text: string
}

let seq = 0
const listeners = new Set<(items: ToastItem[]) => void>()
let items: ToastItem[] = []

function emit(): void {
  for (const l of listeners) l([...items])
}

export const toast = {
  push(tone: ToastTone, text: string): void {
    const id = ++seq
    items = [...items, { id, tone, text }].slice(-4)
    emit()
    setTimeout(() => {
      items = items.filter((i) => i.id !== id)
      emit()
    }, 4000)
  },
  info(text: string) {
    this.push('info', text)
  },
  ok(text: string) {
    this.push('ok', text)
  },
  warn(text: string) {
    this.push('warn', text)
  },
  error(text: string) {
    this.push('error', text)
  }
}

export function ToastHost(): React.JSX.Element {
  const [list, setList] = useState<ToastItem[]>(items)
  useEffect(() => {
    listeners.add(setList)
    return () => void listeners.delete(setList)
  }, [])
  return (
    <div className="toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={`toast toast-${t.tone}`}>
          {t.text}
        </div>
      ))}
    </div>
  )
}

export function Modal({
  open,
  title,
  children,
  footer,
  onClose,
  wide
}: {
  open: boolean
  title: string
  children?: ReactNode
  footer?: ReactNode
  onClose: () => void
  /** 宽版弹窗：内容多（如风格选择器）时用 */
  wide?: boolean
}): React.JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null)
  // 父级每次渲染都会传新的 onClose / footer 回调；用 ref 保存最新值，
  // 让 keydown effect 只在「打开/关闭」时挂载一次，输入时不再重跑、不抢焦点。
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    if (!open) return
    const overlayId = pushOverlay(nextOverlayId('modal'))
    const prev = document.activeElement as HTMLElement | null
    const focusables = (): HTMLElement[] =>
      Array.from(
        ref.current?.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        ) ?? []
      ).filter((el) => !el.hasAttribute('disabled'))
    // 优先把焦点给多行输入（重跑弹窗的「希望改成」），其次单行输入/下拉，最后按钮
    const firstField =
      ref.current?.querySelector<HTMLElement>('textarea:not([disabled])') ??
      ref.current?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled])')
    ;(firstField ?? focusables()[0])?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (!isTopOverlay(overlayId)) return
      const list = focusables()
      const active = list.indexOf(document.activeElement as HTMLElement)
      const action = modalKeyAction({
        key: e.key,
        shiftKey: e.shiftKey,
        isComposing: e.isComposing,
        keyCode: e.keyCode,
        atFirst: active === 0,
        atLast: active === list.length - 1,
        focusableCount: list.length
      })
      if (action === 'close') {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
        return
      }
      if (action === 'trap-next' || action === 'trap-prev') {
        e.preventDefault()
        const target = nextFocusIndex(active, list.length, action === 'trap-prev')
        if (target >= 0) list[target]?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      popOverlay(overlayId)
      window.removeEventListener('keydown', onKey)
      prev?.focus()
    }
  }, [open])

  if (!open) return null
  return (
    <div className="overlay" onClick={onClose} role="presentation">
      <div ref={ref} className={wide ? 'modal modal-wide' : 'modal'} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  )
}

interface ConfirmRequest {
  title: string
  message: string
  /** 主按钮文案，默认「确认」 */
  confirmText?: string
  /** 次按钮文案，默认「取消」 */
  cancelText?: string
  /** 主按钮是否用危险色，默认 true；纯提示类确认传 false */
  danger?: boolean
  resolve: (v: boolean) => void
}

let confirmState: ConfirmRequest | null = null
const confirmListeners = new Set<(v: ConfirmRequest | null) => void>()

export function confirmDialog(
  title: string,
  message: string,
  opts?: { confirmText?: string; cancelText?: string; danger?: boolean }
): Promise<boolean> {
  return new Promise((resolve) => {
    confirmState = { title, message, ...(opts ?? {}), resolve }
    for (const l of confirmListeners) l(confirmState)
  })
}

export function ConfirmHost(): React.JSX.Element {
  const [req, setReq] = useState<ConfirmRequest | null>(null)
  useEffect(() => {
    const fn = (v: ConfirmRequest | null): void => setReq(v)
    confirmListeners.add(fn)
    return () => void confirmListeners.delete(fn)
  }, [])

  const finish = (v: boolean): void => {
    req?.resolve(v)
    confirmState = null
    setReq(null)
    for (const l of confirmListeners) l(null)
  }

  return (
    <Modal
      open={req !== null}
      title={req?.title ?? ''}
      onClose={() => finish(false)}
      footer={
        <>
          <button type="button" className="btn" onClick={() => finish(false)}>
            {req?.cancelText ?? '取消'}
          </button>
          <button
            type="button"
            className={req?.danger === false ? 'btn btn-primary' : 'btn btn-danger'}
            onClick={() => finish(true)}
          >
            {req?.confirmText ?? '确认'}
          </button>
        </>
      }
    >
      <p>{req?.message}</p>
    </Modal>
  )
}

export { confirmState }
