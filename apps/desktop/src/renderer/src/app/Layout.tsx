import type { ReactNode } from 'react'
import { ROUTE_LABELS, routeHref } from './router'
import type { RouteKey } from './router'
import { EmptyState } from '../ui/states'

const NAV: { key: RouteKey; label: string; group: 'project' | 'work' | 'system' }[] = [
  { key: 'home', label: '首页', group: 'project' },
  { key: 'project', label: '项目', group: 'project' },
  { key: 'script', label: '剧本', group: 'work' },
  { key: 'storyboard', label: '分镜', group: 'work' },
  { key: 'prompt', label: '提示词', group: 'work' },
  { key: 'assets', label: '资产', group: 'work' },
  { key: 'generate', label: '生成', group: 'work' },
  { key: 'approval', label: '审批', group: 'work' },
  { key: 'report', label: '报告', group: 'work' },
  { key: 'usage', label: '用量', group: 'work' },
  { key: 'voice', label: '音色', group: 'work' },
  { key: 'diagnostics', label: '自检', group: 'system' },
  { key: 'settings', label: '设置', group: 'system' }
]

export function Layout({
  route,
  version,
  hasProject,
  children,
  onNavigate
}: {
  route: RouteKey
  version: string
  hasProject: boolean
  children: ReactNode
  onNavigate: (key: RouteKey) => void
}): React.JSX.Element {
  const needsProject = !['home', 'project', 'settings'].includes(route)
  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">导演台</div>
        <nav>
          {NAV.filter((n) => n.group === 'project').map((n) => (
            <a
              key={n.key}
              href={routeHref(n.key)}
              className={route === n.key ? 'nav-item active' : 'nav-item'}
              onClick={(e) => {
                e.preventDefault()
                onNavigate(n.key)
              }}
            >
              {n.label}
            </a>
          ))}
          <div className="nav-group">生产</div>
          {NAV.filter((n) => n.group === 'work').map((n) => (
            <a
              key={n.key}
              href={routeHref(n.key)}
              className={route === n.key ? 'nav-item active' : 'nav-item'}
              onClick={(e) => {
                e.preventDefault()
                onNavigate(n.key)
              }}
            >
              {n.label}
            </a>
          ))}
          <div className="nav-group">系统</div>
          {NAV.filter((n) => n.group === 'system').map((n) => (
            <a
              key={n.key}
              href={routeHref(n.key)}
              className={route === n.key ? 'nav-item active' : 'nav-item'}
              onClick={(e) => {
                e.preventDefault()
                onNavigate(n.key)
              }}
            >
              {n.label}
            </a>
          ))}
        </nav>
        <div className="sidebar-foot">{hasProject ? '项目已打开' : '未打开项目'}</div>
      </aside>

      <div className="main">
        <header className="topbar">
          <strong>{ROUTE_LABELS[route]}</strong>
          <span className="muted">v{version}</span>
        </header>
        <main className="content">
          {needsProject && !hasProject ? (
            <section className="panel">
              <h2>{ROUTE_LABELS[route]}</h2>
              <EmptyState title="尚未打开项目" hint="项目创建/打开界面在 008 接入；当前可先体验设置页。" />
            </section>
          ) : (
            children
          )}
        </main>
        <footer className="statusbar">
          <span>{ROUTE_LABELS[route]}</span>
          <span className="muted">本地数据 · 不上传</span>
        </footer>
      </div>
    </div>
  )
}
