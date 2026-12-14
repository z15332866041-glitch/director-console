import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Layout } from './app/Layout'
import { HomePage } from './app/pages'
import { ProjectPage } from './app/ProjectPage'
import { ScriptPage } from './app/ScriptPage'
import { StoryboardPage } from './app/StoryboardPage'
import { PromptPage } from './app/PromptPage'
import { AssetsPage } from './app/AssetsPage'
import { GeneratePage } from './app/GeneratePage'
import { ApprovalPage } from './app/ApprovalPage'
import { UsagePage } from './app/UsagePage'
import { ReportPage } from './app/ReportPage'
import { VoicePage } from './app/VoicePage'
import { DiagnosticsPage } from './app/DiagnosticsPage'
import { parseHash, parseHashQuery, ROUTE_LABELS } from './app/router'
import type { RouteKey } from './app/router'
import type { AssetFilter } from './app/assetsWall'
import Settings from './Settings'
import { ConfirmHost, ToastHost } from './ui/feedback'
import { AgentDock } from './ui/AgentDock'
import { AssistantPage } from './app/AssistantPage'
import { PlaceholderPage } from './app/pages'
import { EpisodeProvider } from './app/EpisodeContext'

const ASSET_FILTERS: AssetFilter[] = ['all', 'character', 'scene', 'prop', 'generated']

function filterOf(hash: string): AssetFilter | undefined {
  const raw = parseHashQuery(hash)['filter']
  return raw && (ASSET_FILTERS as string[]).includes(raw) ? (raw as AssetFilter) : undefined
}

export default function App(): React.JSX.Element {
  const [hash, setHash] = useState(() => window.location.hash)
  const [version, setVersion] = useState('…')
  const [project, setProject] = useState<Project | null>(null)
  const route = parseHash(hash)

  useEffect(() => {
    const sync = (): void => {
      const raw = window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? ''
      if (raw === 'characters') {
        // 旧地址迁移：角色库已并入资产页，停在「人物」
        window.location.replace('#/assets?filter=character')
        return
      }
      setHash(window.location.hash)
    }
    sync()
    window.addEventListener('hashchange', sync)
    return () => window.removeEventListener('hashchange', sync)
  }, [])

  useEffect(() => {
    void window.dc.app.getVersion().then((r) => {
      if (r.ok) setVersion(r.data)
    })
  }, [])

  const navigate = (key: RouteKey): void => {
    window.location.hash = `#/${key}`
    setHash(`#/${key}`)
  }

  const body =
    route === 'home' ? (
      <HomePage version={version} project={project} />
    ) : route === 'project' ? (
      <ProjectPage
        onOpened={(p) => {
          setProject(p)
          navigate('script')
        }}
      />
    ) : route === 'script' ? (
      <ScriptPage project={project} />
    ) : route === 'storyboard' ? (
      <StoryboardPage project={project} />
    ) : route === 'prompt' ? (
      <PromptPage project={project} />
    ) : route === 'assets' ? (
      <AssetsPage project={project} initialFilter={filterOf(hash)} />
    ) : route === 'generate' ? (
      <GeneratePage project={project} />
    ) : route === 'approval' ? (
      <ApprovalPage project={project} />
    ) : route === 'usage' ? (
      <UsagePage project={project} />
    ) : route === 'voice' ? (
      <VoicePage project={project} />
    ) : route === 'assistant' ? (
      <AssistantPage project={project} />
    ) : route === 'diagnostics' ? (
      <DiagnosticsPage project={project} />
    ) : route === 'report' ? (
      <ReportPage project={project} />
    ) : route === 'settings' ? (
      <Settings project={project} />
    ) : (
      <PlaceholderPage title={ROUTE_LABELS[route]} hint="该模块尚未接入。" />
    )

  return (
    <EpisodeProvider projectPath={project?.path ?? ''}>
      <Layout
        route={route}
        version={version}
        hasProject={project !== null}
        projectName={project?.name ?? null}
        onNavigate={navigate}
      >
        {body}
      </Layout>
      <AgentDock project={project} onNavigate={navigate} />
      <ToastHost />
      <ConfirmHost />
    </EpisodeProvider>
  )
}
