import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { ROUTE_LABELS, routeHref } from './router'
import type { RouteKey } from './router'
import { EmptyState } from '../ui/states'
import { toggleTheme } from '../ui/theme'
import type { Theme } from '../ui/theme'
import { EpisodeSwitcher } from './EpisodeSwitcher'

const NAV_GROUPS: { key: string; label: string; items: { key: RouteKey; label: string }[] }[] = [
  {
    key: 'project',
    label: '项目',
    items: [
      { key: 'home', label: '首页' },
      { key: 'project', label: '项目管理' }
    ]
  },
  {
    key: 'script',
    label: '剧本与分镜',
    items: [
      { key: 'script', label: '剧本' },
      { key: 'storyboard', label: '分镜' },
      { key: 'prompt', label: '提示词' }
    ]
  },
  {
    key: 'produce',
    label: '生产',
    items: [
      { key: 'characters', label: '角色库' },
      { key: 'assets', label: '资产' },
      { key: 'voice', label: '音色' },
      { key: 'generate', label: '生成' },
      { key: 'approval', label: '审批' }
    ]
  },
  {
    key: 'deliver',
    label: '交付',
    items: [
      { key: 'report', label: '报告' },
      { key: 'usage', label: '用量' }
    ]
  },
  {
    key: 'system',
    label: '系统',
    items: [
      { key: 'diagnostics', label: '自检' },
      { key: 'settings', label: '设置' }
    ]
  }
]

function groupOf(route: RouteKey): string {
  return NAV_GROUPS.find((g) => g.items.some((i) => i.key === route))?.key ?? 'project'
}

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
  const wide = ['generate', 'characters', 'assets', 'approval', 'report', 'voice', 'usage', 'home'].includes(route)
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light'
  )
  const [open, setOpen] = useState<Record<string, boolean>>(() => ({ [groupOf(route)]: true }))
  useEffect(() => {
    setOpen((prev) => ({ ...prev, [groupOf(route)]: true }))
  }, [route])
  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">导演台</div>
        <EpisodeSwitcher />
        <nav>
          {NAV_GROUPS.map((g) => {
            const isOpen = open[g.key] ?? false
            const hasActive = g.items.some((i) => i.key === route)
            return (
              <div key={g.key} className="nav-section">
                <button
                  type="button"
                  className={hasActive ? 'nav-parent active' : 'nav-parent'}
                  onClick={() => setOpen((prev) => ({ ...prev, [g.key]: !isOpen }))}
                  aria-expanded={isOpen}
                >
                  <span className="nav-caret">{isOpen ? '▾' : '▸'}</span>
                  {g.label}
                </button>
                {isOpen ? (
                  <div className="nav-children">
                    {g.items.map((n) => (
                      <a
                        key={n.key}
                        href={routeHref(n.key)}
                        className={route === n.key ? 'nav-item child active' : 'nav-item child'}
                        onClick={(e) => {
                          e.preventDefault()
                          onNavigate(n.key)
                        }}
                      >
                        {n.label}
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
        </nav>
        <div className="sidebar-foot">{hasProject ? '项目已打开' : '未打开项目'}</div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-tools">
            <strong>{ROUTE_LABELS[route]}</strong>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setTheme(toggleTheme())}
              title={theme === 'dark' ? '切到浅色主题' : '切到深色主题'}
            >
              ◐ 主题
            </button>
          </div>
          <span className="muted">v{version}</span>
        </header>
        <main className={wide ? 'content content-wide' : 'content'}>
          {needsProject && !hasProject ? (
            <section className="panel">
              <h2>{ROUTE_LABELS[route]}</h2>
              <EmptyState title="尚未打开项目" hint="先到「项目管理」新建或打开一个项目。" />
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
