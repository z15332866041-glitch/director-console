import { Component } from 'react'
import type { ErrorInfo, ReactNode } from 'react'

interface Props {
  children: ReactNode
}
interface State {
  message: string | null
}

export default class ErrorBoundary extends Component<Props, State> {
  override state: State = { message: null }

  static getDerivedStateFromError(e: Error): State {
    return { message: e.message }
  }

  override componentDidCatch(e: Error, info: ErrorInfo): void {
    console.error('renderer error', e.message, info.componentStack)
  }

  override render(): ReactNode {
    if (this.state.message) {
      return (
        <main className="shell">
          <h1>界面出错了</h1>
          <p className="subtitle">{this.state.message}</p>
          <p className="subtitle">可复制该信息反馈；应用数据未受影响。</p>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(this.state.message ?? '')
            }}
          >
            复制诊断信息
          </button>
        </main>
      )
    }
    return this.props.children
  }
}
