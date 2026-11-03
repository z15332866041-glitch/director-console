import { useEffect, useState } from 'react'

export default function App(): React.JSX.Element {
  const [version, setVersion] = useState('…')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void window.dc.app.getVersion().then((r) => {
      if (r.ok) setVersion(r.data)
      else setError(`${r.error.code}: ${r.error.message}`)
    })
  }, [])

  return (
    <main className="shell">
      <h1>导演台</h1>
      <p className="subtitle">AI 短剧本地生产操作系统 · 骨架阶段</p>
      <dl className="meta">
        <dt>版本</dt>
        <dd>{version}</dd>
        <dt>下一步</dt>
        <dd>TICKET-004 项目 CRUD</dd>
      </dl>
      {error ? <p className="error">{error}</p> : null}
    </main>
  )
}
