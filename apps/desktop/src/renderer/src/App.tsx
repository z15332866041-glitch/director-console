import { useEffect, useState } from 'react'
import { Layout } from './app/Layout'
import { HomePage } from './app/pages'
import { parseHash, ROUTE_LABELS } from './app/router'
import type { RouteKey } from './app/router'
import Settings from './Settings'
import { ConfirmHost, ToastHost } from './ui/feedback'
import { PlaceholderPage } from './app/pages'

const PLACEHOLDERS: Partial<Record<RouteKey, { hint: string }>> = {
  project: { hint: '新建/打开/最近项目在 008 接入。' },
  script: { hint: '剧本文本与结构化抽取在 009–012 接入。' },
  storyboard: { hint: '分镜生成与编辑在 013–017 接入。' },
  prompt: { hint: '模板与提示词渲染在 018–022 接入。' },
  assets: { hint: '资产库与生图在 023–027 接入。' },
  generate: { hint: '工作流档案与生成调度在 028–036 接入。' },
  approval: { hint: '审批与实时改词在 042–043 接入。' },
  report: { hint: '质检报告与导出在 044–046 接入。' }
}

export default function App(): React.JSX.Element {
  const [route, setRoute] = useState<RouteKey>(() => parseHash(window.location.hash))
  const [version, setVersion] = useState('…')
  const [hasProject] = useState(false)

  useEffect(() => {
    const onHash = (): void => setRoute(parseHash(window.location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    void window.dc.app.getVersion().then((r) => {
      if (r.ok) setVersion(r.data)
    })
  }, [])

  const navigate = (key: RouteKey): void => {
    window.location.hash = `#/${key}`
    setRoute(key)
  }

  const body =
    route === 'home' ? (
      <HomePage version={version} />
    ) : route === 'settings' ? (
      <Settings />
    ) : (
      <PlaceholderPage
        title={ROUTE_LABELS[route]}
        hint={PLACEHOLDERS[route]?.hint ?? '该模块尚未接入。'}
      />
    )

  return (
    <>
      <Layout route={route} version={version} hasProject={hasProject} onNavigate={navigate}>
        {body}
      </Layout>
      <ToastHost />
      <ConfirmHost />
    </>
  )
}
