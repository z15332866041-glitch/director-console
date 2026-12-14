import { useEffect, useRef, useState } from 'react'
import type { Project } from '@dc/contracts'
import { useEpisode } from '../app/EpisodeContext'
import { episodeNoLabel } from '../app/episodeStore'
import { toast } from './feedback'
import { isTopOverlay, nextOverlayId, popOverlay, pushOverlay, shouldHandleEscape } from './modalKeys'
import './agentDock.css'

interface Turn {
  role: 'user' | 'assistant'
  content: string
}

interface Proposal {
  tool: string
  args: Record<string, unknown>
  reason: string
}

interface PlanResult {
  index: number
  total: number
  tool: string
  ok: boolean
  state: 'done' | 'failed' | 'skipped'
  summary: string
}

type BusyKind = 'chat' | 'plan' | 'exec'

const EXAMPLES = ['现在项目到哪一步了？', '帮我抽取剧本结构', '把第 3 段提示词改得更克制']

const NO_PROJECT_HINT = '先打开项目才能读写剧本/生成'

/**
 * 全局助手浮窗：挂在 App 层，跨路由保持状态。
 * 没有项目时也能唤起，只做提示，不调用后端。
 */
export function AgentDock({
  project,
  onNavigate
}: {
  project: Project | null
  onNavigate: (key: 'project') => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState<BusyKind | null>(null)
  const [proposal, setProposal] = useState<Proposal | null>(null)
  const [plan, setPlan] = useState<Proposal[] | null>(null)
  const [planResults, setPlanResults] = useState<PlanResult[]>([])
  const [notice, setNotice] = useState('')

  const bodyRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const projectPath = project?.path ?? null
  const scope = useEpisode()
  const currentEpisode = scope.currentEpisode
  const episodeId = scope.currentEpisodeId ?? undefined
  const episodeLabel = currentEpisode ? `第 ${episodeNoLabel(currentEpisode.no)} 集` : ''

  // 换项目就换会话，避免把上一个项目的气泡带过来
  useEffect(() => {
    setTurns([])
    setProposal(null)
    setPlan(null)
    setPlanResults([])
    setNotice('')
  }, [projectPath])

  // 切集：上一集的提议/计划是按旧集算出来的，执行会写到新集，必须清掉；
  // 已经发出的对话保留，新消息一律带当前集。
  const prevEpisodeRef = useRef<string | null>(null)
  useEffect(() => {
    const prev = prevEpisodeRef.current
    prevEpisodeRef.current = scope.currentEpisodeId
    if (!prev || prev === scope.currentEpisodeId) return
    setProposal(null)
    setPlan(null)
    setPlanResults([])
    if (open && scope.currentEpisode) {
      setNotice(`已切换到第 ${episodeNoLabel(scope.currentEpisode.no)} 集，后续对话与工具调用都作用在这一集`)
    }
  }, [open, scope.currentEpisodeId, scope.currentEpisode])

  // 面板打开时按 Esc 关闭；走统一 LIFO 弹层栈，后开先关并屏蔽中文输入法组合态
  useEffect(() => {
    if (!open) return
    const overlayId = pushOverlay(nextOverlayId('agent-dock'))
    const onKey = (e: KeyboardEvent): void => {
      if (shouldHandleEscape(e) && isTopOverlay(overlayId)) {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      popOverlay(overlayId)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  // 打开后把焦点放进输入框，便于直接输入
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40)
    return () => window.clearTimeout(timer)
  }, [open])

  useEffect(() => {
    const el = bodyRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns, busy, proposal, plan, planResults, notice, open])

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!text || busy) return
    if (!project) {
      setNotice(NO_PROJECT_HINT)
      toast.warn(NO_PROJECT_HINT)
      return
    }
    const path = project.path
    setNotice('')
    setBusy('chat')
    setTurns((prev) => [...prev, { role: 'user', content: text }])
    setDraft('')
    const r = await window.dc.agent.chat({ projectPath: path, message: text, episodeId })
    setBusy(null)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      setTurns((prev) => [...prev, { role: 'assistant', content: `出错了：${r.error.message}` }])
      return
    }
    setTurns((prev) => [...prev, { role: 'assistant', content: r.data.reply }])
    setProposal(r.data.proposal)
    setPlan(r.data.plan ?? null)
    setPlanResults([])
  }

  const execute = async (): Promise<void> => {
    if (!proposal || !project || busy) return
    setBusy('exec')
    const r = await window.dc.agent.execute({
      projectPath: project.path,
      tool: proposal.tool,
      args: proposal.args,
      episodeId
    })
    setBusy(null)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    toast.ok(r.data.summary)
    setTurns((prev) => [...prev, { role: 'assistant', content: `已执行：${r.data.summary}` }])
    setProposal(null)
  }

  const runPlan = async (): Promise<void> => {
    if (!plan || plan.length === 0 || !project || busy) return
    setBusy('plan')
    const r = await window.dc.agent.runPlan({ projectPath: project.path, steps: plan, episodeId })
    setBusy(null)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    const results = r.data.results.map((x) => ({
      index: x.index,
      total: x.total,
      tool: x.tool,
      ok: x.ok,
      state: x.state,
      summary: x.summary
    }))
    setPlanResults(results)
    const okCount = results.filter((x) => x.ok).length
    toast.ok(`计划执行完成：${okCount}/${results.length} 步成功`)
    setTurns((prev) => [
      ...prev,
      { role: 'assistant', content: `计划执行完成：${okCount}/${results.length} 步成功` }
    ])
  }

  const toggle = (): void => {
    setOpen((prev) => !prev)
  }

  const toggleTitle = open ? '收起导演台助手' : '导演台助手'

  return (
    <>
      <button
        type="button"
        className={open ? 'agent-dock-fab is-open' : 'agent-dock-fab'}
        aria-label={toggleTitle}
        aria-expanded={open}
        aria-controls="agent-dock-panel"
        title={toggleTitle}
        data-tip={toggleTitle}
        onClick={toggle}
      >
        <span aria-hidden="true">{open ? '▾' : '✦'}</span>
      </button>

      {open ? (
        <section id="agent-dock-panel" className="agent-dock-panel" role="dialog" aria-label="导演台助手" aria-modal="false">
          <header className="agent-dock-head">
            <span className="agent-dock-spark" aria-hidden="true">
              ✦
            </span>
            <div className="agent-dock-titles">
              <strong>导演台助手</strong>
              <span className="agent-dock-subline">
                <span className={project ? 'agent-dock-project' : 'agent-dock-project is-empty'}>
                  {project ? project.name : '未打开项目'}
                </span>
                {project && currentEpisode ? (
                  <span className="agent-dock-episode" title="当前集（工具读写都落在这一集）">
                    {episodeLabel}
                  </span>
                ) : null}
              </span>
            </div>
            <button type="button" className="agent-dock-close" aria-label="关闭助手" title="关闭（Esc）" onClick={toggle}>
              ✕
            </button>
          </header>

          <div className="agent-dock-body" ref={bodyRef}>
            {notice ? (
              <p className="agent-dock-note" role="status">
                {notice}
              </p>
            ) : null}

            {turns.map((t, i) => (
              <div key={`${t.role}-${i}`} className={`agent-dock-bubble ${t.role}`}>
                {t.content}
              </div>
            ))}

            {turns.length === 0 ? (
              project ? (
                <div className="agent-dock-empty">
                  <p className="agent-dock-empty-title">可以这样问</p>
                  <ul className="agent-dock-examples">
                    {EXAMPLES.map((q) => (
                      <li key={q}>{q}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="agent-dock-empty">
                  <p className="agent-dock-empty-title">还没有打开项目</p>
                  <p className="agent-dock-empty-hint">{NO_PROJECT_HINT}</p>
                  <button type="button" className="btn btn-primary" onClick={() => onNavigate('project')}>
                    去打开项目
                  </button>
                </div>
              )
            ) : null}

            {busy ? (
              <div className="agent-dock-bubble assistant is-typing" aria-live="polite">
                {busy === 'chat' ? '正在思考' : busy === 'plan' ? '正在执行计划' : '正在执行'}
                <span className="agent-dock-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            ) : null}

            {proposal ? (
              <div className="agent-dock-card">
                <div className="agent-dock-card-head">
                  <strong>建议执行</strong>
                  <code>{proposal.tool}</code>
                </div>
                {proposal.reason ? <p className="agent-dock-card-text">{proposal.reason}</p> : null}
                <code className="agent-dock-args">{JSON.stringify(proposal.args)}</code>
                <div className="agent-dock-actions">
                  <button type="button" className="btn btn-primary" onClick={() => void execute()} disabled={busy !== null}>
                    执行这一步
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setProposal(null)}
                    disabled={busy !== null}
                  >
                    不执行
                  </button>
                </div>
              </div>
            ) : null}

            {plan ? (
              <div className="agent-dock-card">
                <div className="agent-dock-card-head">
                  <strong>建议计划</strong>
                  <span className="muted">{plan.length} 步</span>
                </div>
                <ol className="agent-dock-steps">
                  {plan.map((p, i) => (
                    <li key={`${p.tool}-${i}`}>
                      <code>{p.tool}</code>
                      {p.reason ? <span className="agent-dock-step-reason">{p.reason}</span> : null}
                    </li>
                  ))}
                </ol>
                {planResults.length ? (
                  <ul className="agent-dock-results">
                    {planResults.map((x) => (
                      <li key={x.index} className={x.ok ? 'is-ok' : 'is-fail'}>
                        <span className="agent-dock-result-mark" aria-hidden="true">
                          {x.ok ? '✓' : '✗'}
                        </span>
                        <span className="agent-dock-result-text">
                          {x.index}/{x.total} {x.tool}
                          {x.summary ? `：${x.summary}` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="agent-dock-actions">
                  <button type="button" className="btn btn-primary" onClick={() => void runPlan()} disabled={busy !== null}>
                    执行全部 {plan.length} 步
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setPlan(null)} disabled={busy !== null}>
                    不执行
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <form
            className="agent-dock-compose"
            onSubmit={(e) => {
              e.preventDefault()
              void send()
            }}
          >
            <textarea
              ref={inputRef}
              className="agent-dock-input"
              rows={2}
              placeholder="给助手下指令…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <button type="submit" className="btn btn-primary agent-dock-send" disabled={busy !== null || !draft.trim()}>
              {busy === 'chat' ? '处理中…' : '发送'}
            </button>
          </form>

          <footer className="agent-dock-foot">
            <span>Enter 发送 · Shift+Enter 换行</span>
            <span>Esc 关闭 · 助手只提议，写操作需你确认</span>
          </footer>
        </section>
      ) : null}
    </>
  )
}
