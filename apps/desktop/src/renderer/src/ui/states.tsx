import type { ReactNode } from 'react'

export function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }): React.JSX.Element {
  return (
    <div className="state">
      <p className="state-title">{title}</p>
      {hint ? <p className="state-hint">{hint}</p> : null}
      {action}
    </div>
  )
}

export function ErrorState({
  code,
  message,
  hints,
  onCopy
}: {
  code: string
  message: string
  hints?: string[]
  onCopy?: () => void
}): React.JSX.Element {
  return (
    <div className="state state-error">
      <p className="state-title">
        {code}: {message}
      </p>
      {hints?.length ? (
        <ul className="state-hints">
          {hints.map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
      ) : null}
      {onCopy ? (
        <button type="button" className="btn btn-sm" onClick={onCopy}>
          复制诊断信息
        </button>
      ) : null}
    </div>
  )
}
