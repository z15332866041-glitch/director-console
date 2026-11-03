import { useEffect, useState } from 'react'

export default function App(): React.JSX.Element {
  const [version, setVersion] = useState('…')

  useEffect(() => {
    void window.dc.app.getVersion().then(setVersion)
  }, [])

  return (
    <main className="shell">
      <h1>导演台</h1>
      <p className="subtitle">AI 短剧本地生产操作系统 · 骨架阶段</p>
      <dl className="meta">
        <dt>版本</dt>
        <dd>{version}</dd>
        <dt>下一步</dt>
        <dd>TICKET-002 契约包</dd>
      </dl>
    </main>
  )
}
