import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react'

export function Button(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'default' | 'ghost' | 'primary' | 'danger'
    size?: 'sm' | 'md'
  }
): React.JSX.Element {
  const { variant = 'default', size = 'md', className, ...rest } = props
  return (
    <button
      className={['btn', `btn-${variant}`, size === 'sm' ? 'btn-sm' : '', className ?? ''].filter(Boolean).join(' ')}
      {...rest}
    />
  )
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>): React.JSX.Element {
  return <input className={['input', props.className ?? ''].join(' ').trim()} {...props} />
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>): React.JSX.Element {
  return <select className={['select', props.className ?? ''].join(' ').trim()} {...props} />
}

export function Tag({
  children,
  tone = 'neutral',
  dot = false
}: {
  children: ReactNode
  tone?: 'neutral' | 'ok' | 'warn' | 'danger'
  dot?: boolean
}): React.JSX.Element {
  return (
    <span className={`tag tag-${tone}`}>
      {dot ? <span className="tag-dot" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}

export function ProgressBar({ value, max = 100 }: { value: number; max?: number }): React.JSX.Element {
  const pct = Math.max(0, Math.min(100, (value / (max || 1)) * 100))
  return (
    <div className="progress" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <div className="progress-fill" style={{ width: `${pct}%` }} />
    </div>
  )
}
