import { useEffect, useMemo, useState } from 'react'
import type { Project } from '@dc/contracts'
import { EmptyState } from '../ui/states'
import { AUDIO_RULES } from '../ui/roleRules'
import { Donut, Stat } from '../ui/charts'
import { formatPct, formatSec } from '../ui/charts'
import { homeGaps, missingVoiceNames, progressOf, recentTasks, summarizeTasks, taskStateLabel } from './homeDashboard'
import type { HomeTaskLike, VoiceLike } from './homeDashboard'
import { useEpisode } from './EpisodeContext'

const NEED_KEYS: { id: string; label: string; where: string }[] = [
  { id: 'openai', label: 'LLM / VLM 密钥', where: '设置 → LLM（OpenAI 兼容，opencode go / 智谱 / 通义均可）' },
  { id: 'runninghub', label: 'RunningHub 密钥', where: '设置 → RunningHub（视频生成）' },
  { id: 'agnes', label: 'Agnes 密钥', where: '设置 → Agnes（图片生成）' }
]

export function PlaceholderPage({ title, hint }: { title: string; hint: string }): React.JSX.Element {
  return (
    <section className="panel">
      <h2>{title}</h2>
      <EmptyState title="该模块尚未接入" hint={hint} />
    </section>
  )
}

interface Dashboard {
  segments: number
  shots: number
  passed: number
  totalSec: number
  gapSegments: number
  missingVoices: string[]
  tasks: HomeTaskLike[]
}

export function HomePage({ version, project }: { version: string; project: Project | null }): React.JSX.Element {
  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const epScope = episodeId ? { episodeId } : {}
  const [present, setPresent] = useState<string[]>([])
  const [model, setModel] = useState('')
  const [diag, setDiag] = useState<{ okCount: number; failCount: number } | null>(null)
  const [dash, setDash] = useState<Dashboard | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const keys = await window.dc.settings.listKeys()
      if (alive && keys.ok) setPresent(keys.data.map((k) => k.provider))
      const llm = await window.dc.settings.getLlm()
      if (alive && llm.ok) setModel(llm.data.model)
      const d = await window.dc.diagnostics.run({})
      if (alive && d.ok) setDiag({ okCount: d.data.okCount, failCount: d.data.failCount })
    })()
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    if (!projectPath) {
      setDash(null)
      return
    }
    let alive = true
    void (async () => {
      const [sb, ap, gap, chars, gen] = await Promise.all([
        window.dc.storyboard.get({ projectPath, ...epScope }),
        window.dc.approval.list({ projectPath, ...epScope }),
        window.dc.asset.gap({ projectPath }),
        window.dc.character.list({ projectPath }),
        window.dc.generation.list({ projectPath, ...epScope })
      ])
      if (!alive) return
      const segments = sb.ok ? (sb.data.segments as { no: number; timing?: { actualSec?: number }; shots?: unknown[] }[]) : []
      setDash({
        segments: segments.length,
        shots: segments.reduce((sum, s) => sum + (Array.isArray(s.shots) ? s.shots.length : 0), 0),
        passed: ap.ok ? (ap.data as { verdict: string | null }[]).filter((a) => a.verdict === 'pass').length : 0,
        totalSec: segments.reduce((sum, s) => sum + (Number(s.timing?.actualSec) || 0), 0),
        gapSegments: gap.ok ? gap.data.length : 0,
        missingVoices: chars.ok ? missingVoiceNames(chars.data as unknown as VoiceLike[]) : [],
        tasks: gen.ok ? (gen.data as unknown as HomeTaskLike[]) : []
      })
    })()
    return () => {
      alive = false
    }
  }, [projectPath, episodeId])

  const missingKeys = NEED_KEYS.filter((k) => !present.includes(k.id))
  const progress = progressOf(dash?.passed ?? 0, dash?.segments ?? 0)
  const gaps = useMemo(
    () =>
      homeGaps({
        missingKeys: missingKeys.map((k) => k.label.replace(' 密钥', '')),
        model,
        gapSegments: dash?.gapSegments ?? 0,
        missingVoices: dash?.missingVoices ?? []
      }),
    [present, model, dash]
  )
  const tasks = useMemo(() => recentTasks(dash?.tasks ?? [], 5), [dash])
  const taskStats = useMemo(() => summarizeTasks(dash?.tasks ?? []), [dash])

  return (
    <section className="panel">
      <h1>导演台</h1>
      <p className="subtitle">AI 短剧本地生产操作系统 · v{version}</p>

      {missingKeys.length > 0 ? (
        <div className="notice notice-warn">
          <strong>还差 {missingKeys.length} 个密钥才能出片</strong>
          <ul>
            {missingKeys.map((m) => (
              <li key={m.id}>
                {m.label} —— {m.where}
              </li>
            ))}
          </ul>
          <a className="link" href="#/settings">
            去设置页填写
          </a>
        </div>
      ) : (
        <div className="notice notice-ok">
          <strong>密钥已就绪</strong>
          <span>可以开始建项目、导剧本了。</span>
        </div>
      )}

      {diag && diag.failCount > 0 ? (
        <p className="hint">
          环境自检有 {diag.failCount} 项需要处理（{diag.okCount} 项通过），
          <a className="link" href="#/diagnostics">
            去看看缺什么
          </a>
          。
        </p>
      ) : null}

      {!project ? (
        <EmptyState
          title="还没有打开项目"
          hint="首页仪表盘会显示项目进度、关键缺口和最近任务；先到「项目管理」新建或打开一个项目。"
          action={
            <a className="btn btn-primary" href="#/project">
              去项目管理
            </a>
          }
        />
      ) : (
        <div className="home-grid">
          <div className="dash-card home-progress">
            <div className="section-title">项目进度</div>
            <Donut
              parts={[
                { label: '已通过', value: dash?.passed ?? 0, color: 'var(--accent)' },
                { label: '未通过', value: Math.max(0, (dash?.segments ?? 0) - (dash?.passed ?? 0)), color: 'var(--line)' }
              ]}
              size={148}
              thickness={16}
              center={formatPct(progress.pct)}
              sub={progress.text}
              legend={false}
              ariaLabel="项目审批进度"
            />
            <div className="progress-sub">{progress.sub}</div>
            <div className="home-meta">
              <div>
                <span>项目</span>
                <b className="ellipsis" title={project.name}>
                  {project.name}
                </b>
              </div>
              <div>
                <span>镜头</span>
                <b>{dash?.shots ?? 0}</b>
              </div>
              <div>
                <span>总时长</span>
                <b>{formatSec(dash?.totalSec ?? 0)}</b>
              </div>
              <div>
                <span>任务</span>
                <b>
                  {taskStats.done} 成功 / {taskStats.failed} 失败 / {taskStats.running} 进行中
                </b>
              </div>
            </div>
          </div>

          <div className="dash-main">
            <div className="dash-card">
              <div className="section-title">关键缺口</div>
              <div className="gap-list">
                {gaps.map((g) => (
                  <a key={g.key} className={g.ok ? 'gap ok' : 'gap bad'} href={g.href}>
                    <span className="ic" aria-hidden="true">
                      {g.ok ? '✓' : '!'}
                    </span>
                    <span className="gap-text">
                      <span className="t">
                        {g.label} · {g.value}
                      </span>
                      <span className="s">{g.hint}</span>
                    </span>
                  </a>
                ))}
              </div>
            </div>

            <div className="dash-card">
              <div className="section-title">最近任务（{tasks.length}）</div>
              {tasks.length === 0 ? (
                <p className="inline-note">还没有生成任务；到「生成」页建批次出片。</p>
              ) : (
                <div className="task-list">
                  {tasks.map((task) => {
                    const state = taskStateLabel(task.state)
                    return (
                      <a key={`${task.segmentNo}-${task.version}`} className="task-row" href="#/generate">
                        <span className="seg-no static">段 {String(task.segmentNo).padStart(2, '0')}</span>
                        <span className="muted small">v{task.version}</span>
                        <span className={`badge ${state.badge}`}>{state.label}</span>
                        <span className="muted small ellipsis" title={task.errorCode ?? ''}>
                          {task.errorCode ?? ''}
                        </span>
                        <span style={{ flex: 1 }} />
                        <span className="link">查看</span>
                      </a>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {project ? (
        <div className="home-strip">
          <Stat label="资产缺图" value={`${dash?.gapSegments ?? 0} 段`} tone={dash?.gapSegments ? 'warn' : 'ok'} />
          <Stat label="缺音色角色" value={`${dash?.missingVoices.length ?? 0} 个`} tone={dash?.missingVoices.length ? 'warn' : 'ok'} />
          <Stat label="审批通过" value={`${dash?.passed ?? 0} / ${dash?.segments ?? 0}`} />
          <Stat
            label="下一步"
            value={
              (dash?.segments ?? 0) === 0
                ? '做分镜'
                : (dash?.gapSegments ?? 0) > 0
                  ? '绑参考图'
                  : (dash?.missingVoices.length ?? 0) > 0
                    ? '绑 10s 音色'
                    : '去生成'
            }
            sub="按缺口挨个补齐"
          />
        </div>
      ) : null}

      <details className="panel details-panel">
        <summary>第一次使用，按这个顺序走</summary>
        <ol className="steps">
          <li>
            <strong>填密钥</strong>：设置页填 LLM / RunningHub / Agnes；填完点「测试」。
          </li>
          <li>
            <strong>建项目</strong>：项目管理 → 新建，选画幅与 FPS，自动生成本地项目目录与数据库。
          </li>
          <li>
            <strong>导剧本</strong>：剧本页导入 txt / md / docx，抽取人物与台词，核对后保存。
          </li>
          <li>
            <strong>分镜与提示词</strong>：分镜页生成 15s 分段，提示词页逐段生成并确认。
          </li>
          <li>
            <strong>资产与音色</strong>：资产页人物卡绑参考图与阶段树；音色页统一绑 10s 样本（主角/配角都是 10s）。
          </li>
          <li>
            <strong>生成与审批</strong>：生成页批量出片 → 审批页过片（J/K 切段、A 通过、R 驳回）。
          </li>
          <li>
            <strong>交付</strong>：报告页看统计与图表，导出成片清单、时间码表、配音脚本。
          </li>
        </ol>
        <p className="hint">音频按同框人数分配：{AUDIO_RULES.join('')}</p>
      </details>
    </section>
  )
}
