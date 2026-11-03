import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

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
  onClose
}: {
  open: boolean
  title: string
  children?: ReactNode
  footer?: ReactNode
  onClose: () => void
}): React.JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const prev = document.activeElement as HTMLElement | null
    const focusables = (): HTMLElement[] =>
      Array.from(
        ref.current?.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        ) ?? []
      ).filter((el) => !el.hasAttribute('disabled'))
    focusables()[0]?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
      if (e.key !== 'Tab') return
      const list = focusables()
      if (list.length === 0) return
      const first = list[0]!
      const last = list[list.length - 1]!
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      prev?.focus()
    }
  }, [open, onClose])

  if (!open) return null
  return (
    <div className="overlay" onClick={onClose} role="presentation">
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <strong>{title}</strong>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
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
  resolve: (v: boolean) => void
}

let confirmState: ConfirmRequest | null = null
const confirmListeners = new Set<(v: ConfirmRequest | null) => void>()

export function confirmDialog(title: string, message: string): Promise<boolean> {
  return new Promise((resolve) => {
    confirmState = { title, message, resolve }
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
            取消
          </button>
          <button type="button" className="btn btn-danger" onClick={() => finish(true)}>
            确认
          </button>
        </>
      }
    >
      <p>{req?.message}</p>
    </Modal>
  )
}

export { confirmState }
