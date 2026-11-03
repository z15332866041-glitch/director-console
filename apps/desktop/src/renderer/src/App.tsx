import { useEffect, useState } from 'react'
import Settings from './Settings'

type Page = 'home' | 'settings'

export default function App(): React.JSX.Element {
  const [page, setPage] = useState<Page>('home')
  const [version, setVersion] = useState('…')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.dc.app.getVersion().then((r) => {
      if (r.ok) setVersion(r.data)
      else setError(`${r.error.code}: ${r.error.message}`)
    })
  }, [])

  return (
    <div className="app">
      <nav className="tabs">
        <strong>导演台</strong>
        <button type="button" className={page === 'home' ? 'active' : ''} onClick={() => setPage('home')}>
          首页
        </button>
        <button type="button" className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}>
          设置
        </button>
      </nav>

      <main className="content">
        {page === 'home' ? (
          <section className="panel">
            <h1>导演台</h1>
            <p className="subtitle">AI 短剧本地生产操作系统 · 骨架阶段</p>
            <dl className="meta">
              <dt>版本</dt>
              <dd>{version}</dd>
              <dt>下一步</dt>
              <dd>TICKET-007 UI 基座 / 项目页</dd>
            </dl>
            {error ? <p className="error">{error}</p> : null}
          </section>
        ) : (
          <Settings />
        )}
      </main>
    </div>
  )
}
