import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project, ShotBoardShotView } from '@dc/contracts'
import { Button, Input, Select, Tag } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { confirmDialog, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import { Chips, Drawer, Pager } from '../ui/wallUi'
import { pageSlice } from '../ui/wall'
import { useFirstFrame } from '../ui/thumb'
import { failureReason } from '../ui/errors'
import { RerunFeedbackDialog, shotRefsOf } from './RerunFeedbackDialog'
import type { RerunTarget } from './RerunFeedbackDialog'
import { useEpisode } from './EpisodeContext'
import {
  buildSegmentCards,
  cardHint,
  filterSegmentCards,
  SEG_FILTERS,
  STATE_BADGE,
  STATE_LABEL,
  stateDot,
  summarize
} from './generateWall'
import type { ApprovalLike, GenTaskLike, SegFilter, SegmentCard, SegmentLike } from './generateWall'
import {
  batchEntryDisabled,
  canReviewSegment,
  shouldAutoReview
} from './selfLearnWall'

interface Profile {
  id: string
  name: string
  provider: string
  workflowId: string
  slots: { nodeId: string; classType: string; fieldName: string; mediaType: string; unit?: 'frames' | 'seconds' }[]
  summary: { text: number; image: number; audio: number }
  capability: { maxImages: number; maxAudioClips: number; maxAudioSeconds: number }
}

interface CapEdit {
  maxImages: string
  maxAudioClips: string
  maxAudioSeconds: string
}

const PROFILE_KEY = 'dc.workflowProfileId'


interface RefItem {
  order: number
  name: string
  path: string
  exists: boolean
}

interface VersionItem {
  file: string
  version: number
  bytes: number
}

const PAGE_SIZES = [12, 20, 40]

interface SelfLearnSuggestionView {
  id: string
  type: 'prompt' | 'reference' | 'params' | 'rule'
  title: string
  problem: string
  fix: string
  revisedPrompt?: string
}

interface SelfLearnReviewState {
  segmentNo: number
  videoPath: string
  prompt: string
  loading: boolean
  error: string | null
  frames: string[]
  summary: string
  suggestions: SelfLearnSuggestionView[]
  /** 默认不勾：用户确认后才应用，不确认不落库 */
  selected: Set<string>
}

const SUGGESTION_TYPE_LABEL: Record<SelfLearnSuggestionView['type'], string> = {
  prompt: '提示词',
  reference: '参考图',
  params: '参数',
  rule: '经验'
}

const SUGGESTION_TYPE_TONE: Record<SelfLearnSuggestionView['type'], 'neutral' | 'ok' | 'warn' | 'danger'> = {
  prompt: 'ok',
  reference: 'warn',
  params: 'neutral',
  rule: 'ok'
}

function fmtDur(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '—'
  return `${sec.toFixed(2)}s`
}

interface TtsLineItem {
  shotNo: number
  startSec: number
  endSec: number
  kind: 'vo' | 'inner'
  speaker: string
  text: string
}

async function copyClipboardText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    /* fallback */
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}

export function GeneratePage({ project }: { project: Project | null }): React.JSX.Element {
  const [segments, setSegments] = useState<SegmentLike[]>([])
  const [tasks, setTasks] = useState<GenTaskLike[]>([])
  const [approvals, setApprovals] = useState<ApprovalLike[]>([])
  const [prompts, setPrompts] = useState<Record<number, string>>({})
  const [ttsBySeg, setTtsBySeg] = useState<Record<number, TtsLineItem[]>>({})
  const [refsCount, setRefsCount] = useState<Record<number, number>>({})
  const [costBySeg, setCostBySeg] = useState<Record<number, number>>({})
  const [costUnit, setCostUnit] = useState('')
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [profileId, setProfileId] = useState('')
  const [caps, setCaps] = useState<Record<string, CapEdit>>({})

  const [filter, setFilter] = useState<SegFilter>('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(20)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [hoverNo, setHoverNo] = useState<number | null>(null)
  const [openNo, setOpenNo] = useState<number | null>(null)
  const [rerunTarget, setRerunTarget] = useState<RerunTarget | null>(null)
  const [selfLearn, setSelfLearn] = useState<{ enabled: boolean; lessons: string[] }>({ enabled: false, lessons: [] })
  const [review, setReview] = useState<SelfLearnReviewState | null>(null)
  const [reviewApplying, setReviewApplying] = useState(false)

  const [drawerRefs, setDrawerRefs] = useState<RefItem[]>([])
  const [drawerVersions, setDrawerVersions] = useState<VersionItem[]>([])
  const [drawerLoading, setDrawerLoading] = useState(false)

  /** 每个运行中任务的计时起点（ms）。存 localStorage，刷新后不丢，避免计时归零。 */
  const startedAtRef = useRef<Record<string, number>>({})
  /** 「工作流档案与导入」折叠块：档案为空时用按钮把它展开并滚到视野里 */
  const profileImportRef = useRef<HTMLDetailsElement | null>(null)
  const [nowTick, setNowTick] = useState(() => Date.now())
  /** load() 的最新引用：供轮询 effect 稳定调用，不把 load 塞进依赖导致定时器反复重建。 */
  const loadRef = useRef<() => Promise<void>>(async () => {})
  const reqIdRef = useRef(0)
  /** 防双击重复提交（生成/重试/取消/审批/单镜头生成） */
  const inFlightRef = useRef<Set<string>>(new Set())

  const [boardOpen, setBoardOpen] = useState(false)
  const [boardShots, setBoardShots] = useState<ShotBoardShotView[]>([])
  const [boardLoading, setBoardLoading] = useState(false)
  const [boardBusyId, setBoardBusyId] = useState<string | null>(null)

  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [workflowId, setWorkflowId] = useState('')
  const [graphJson, setGraphJson] = useState('')
  const [graphFile, setGraphFile] = useState('')
  const [preflight, setPreflight] = useState<{
    issues: { level: string; code: string; message: string }[]
    errors: number
    warnings: number
    canProceed: boolean
  } | null>(null)
  const [batches, setBatches] = useState<
    { id: string; state: string; from: number; to: number; episodeId: string | null; progress: Record<string, number> }[]
  >([])
  const [cost, setCost] = useState<{
    totals: Record<string, number>
    perTaskEstimate: number
    budget: number
    exceeded: boolean
    tasks: number
  } | null>(null)
  const [perTask, setPerTask] = useState('0')
  const [budget, setBudget] = useState('0')
  const [audits, setAudits] = useState<{ id: string; at: string; action: string; target: string | null }[]>([])
  const [ocrJson, setOcrJson] = useState('')
  const [ocrResult, setOcrResult] = useState<{ subtitleCount: number; overlayCount: number } | null>(null)
  const [faceJson, setFaceJson] = useState('')
  const [faceResult, setFaceResult] = useState<{ checked: number; flagged: number; issues: { message: string }[] } | null>(
    null
  )

  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const epScope = episodeId ? { episodeId } : {}
  // 批次属于集：切集后只展示本集批次，旧批次（无集）保持可见
  const visibleBatches = useMemo(
    () => batches.filter((b) => !b.episodeId || !episodeId || b.episodeId === episodeId),
    [batches, episodeId]
  )

  const load = async (profileOverride?: string): Promise<void> => {
    if (!projectPath) return
    const reqId = ++reqIdRef.current
    const p = projectPath
    const activeProfile = profileOverride ?? profileId
    const [sb, gen, appr, pr, wf, dash, cs, b, a, sl] = await Promise.all([
      window.dc.storyboard.get({ projectPath: p, ...epScope }),
      window.dc.generation.list({ projectPath: p, ...epScope }),
      window.dc.approval.list({ projectPath: p, ...epScope }),
      window.dc.prompt.list({ projectPath: p, ...epScope }),
      window.dc.workflow.list({ projectPath: p }),
      window.dc.cost.dashboard({ projectPath: p, topN: 5 }),
      window.dc.cost.summary({ projectPath: p, ...epScope }),
      window.dc.batch.list({ projectPath: p }),
      window.dc.audit.list({ projectPath: p, limit: 50 }),
      window.dc.selfLearn.getState({ projectPath: p })
    ])
    if (reqId !== reqIdRef.current) return
    if (sl.ok) setSelfLearn(sl.data)
    if (sb.ok) {
      const list = sb.data.segments as unknown as SegmentLike[]
      setSegments(list)
      void Promise.all(
        list.map((seg) =>
          window.dc.asset.manifest({
            projectPath: p,
            segmentNo: seg.no,
            ...epScope,
            ...(activeProfile ? { profileId: activeProfile } : {})
          }).then((r) => [seg.no, r.ok ? r.data.refs.length : 0] as const)
        )
      ).then((entries) => {
        if (reqId === reqIdRef.current) setRefsCount(Object.fromEntries(entries))
      })
    }
    // generation.list 实际返回带 errorMessage 的任务行，共享声明里只列了 errorCode
    if (gen.ok) {
      const rows = gen.data as unknown as GenTaskLike[]
      setTasks(rows)
      // 维护运行中任务的计时起点：新出现的任务记 now（减去已跑时长），结束的立刻清掉
      const KEY = 'dc-gen-started'
      let store: Record<string, number> = {}
      try {
        store = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>
      } catch {
        store = {}
      }
      const running = new Set(rows.filter((t) => String(t.state) === 'running' || String(t.state) === 'queued').map((t) => String(t.id)))
      for (const id of Object.keys(store)) if (!running.has(id)) delete store[id]
      for (const t of rows) {
        const id = String(t.id)
        if (!running.has(id) || store[id]) continue
        const done = Number(t.elapsedMs ?? 0)
        store[id] = Date.now() - (Number.isFinite(done) ? done : 0)
      }
      startedAtRef.current = store
      try {
        localStorage.setItem(KEY, JSON.stringify(store))
      } catch {
        // localStorage 不可用时只影响刷新后的计时，不影响生成
      }
    }
    if (appr.ok) setApprovals(appr.data as unknown as ApprovalLike[])
    if (pr.ok) {
      setPrompts(Object.fromEntries(pr.data.map((x) => [x.no, x.text])))
      setTtsBySeg(Object.fromEntries(pr.data.filter((x) => (x.ttsLines?.length ?? 0) > 0).map((x) => [x.no, x.ttsLines!])))
    }
    if (wf.ok) {
      setProfiles(wf.data)
      setCaps(
        Object.fromEntries(
          wf.data.map((p) => [
            p.id,
            {
              maxImages: String(p.capability?.maxImages ?? 9),
              maxAudioClips: String(p.capability?.maxAudioClips ?? 3),
              maxAudioSeconds: String(p.capability?.maxAudioSeconds ?? 15)
            }
          ])
        )
      )
      const remembered = localStorage.getItem(PROFILE_KEY)
      setProfileId((cur) =>
        cur && wf.data.some((w) => w.id === cur)
          ? cur
          : wf.data.some((w) => w.id === remembered)
            ? remembered!
            : (wf.data[0]?.id ?? '')
      )
    }
    if (dash.ok) {
      setCostBySeg(Object.fromEntries(dash.data.bySegment.map((s) => [s.no, s.amount])))
      setCostUnit(Object.keys(dash.data.totals)[0] ?? '')
    }
    if (cs.ok) {
      setCost(cs.data)
      setPerTask(String(cs.data.perTaskEstimate))
      setBudget(String(cs.data.budget))
    }
    if (b.ok) setBatches(b.data)
    if (a.ok) setAudits(a.data)
  }

  // 每次渲染后把最新的 load 挂到 ref，供轮询 effect 无重建地调用
  loadRef.current = load

  useEffect(() => {
    void load()
    return () => {
      reqIdRef.current++
    }
  }, [projectPath, episodeId])

  // 切集：勾选与抽屉都属于上一集，清掉避免把同号段当成新集选中
  useEffect(() => {
    setSelected(new Set())
    setOpenNo(null)
  }, [episodeId])

  const cards = useMemo(() => buildSegmentCards({ segments, tasks, approvals }), [segments, tasks, approvals])
  const filtered = useMemo(() => filterSegmentCards(cards, filter, query), [cards, filter, query])
  const stats = useMemo(() => summarize(cards), [cards])
  const visible = pageSlice(filtered, page, size)
  const cardsByNo = useMemo(() => new Map(cards.map((c) => [c.no, c])), [cards])
  const openCard = openNo ? cardsByNo.get(openNo) : undefined

  // 抽屉里的参考图 / 版本历史按需拉，避免一次 156 段全查
  useEffect(() => {
    if (!projectPath || !openNo) return
    let alive = true
    setDrawerLoading(true)
    void (async () => {
      const [m, v] = await Promise.all([
        window.dc.asset.manifest({
          projectPath,
          segmentNo: openNo,
          ...epScope,
          ...(profileId ? { profileId } : {})
        }),
        window.dc.generation.versions({ projectPath, ...epScope, segmentNo: openNo })
      ])
      if (!alive) return
      setDrawerRefs(m.ok ? (m.data.refs as unknown as RefItem[]) : [])
      setDrawerVersions(v.ok ? v.data : [])
      setDrawerLoading(false)
    })()
    return () => {
      alive = false
    }
  }, [projectPath, openNo, profileId, episodeId])

  if (!project) {
    return (
      <section className="panel">
        <h2>生成</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  const toggleSelect = (no: number): void => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(no)) next.delete(no)
      else next.add(no)
      return next
    })
  }

  const toggleAllVisible = (): void => {
    const allSelected = visible.every((c) => selected.has(c.no))
    setSelected((prev) => {
      const next = new Set(prev)
      for (const c of visible) {
        if (allSelected) next.delete(c.no)
        else next.add(c.no)
      }
      return next
    })
  }

  const batchRerun = async (): Promise<void> => {
    if (selfLearn.enabled) {
      toast.warn('自学习优化开启时只支持逐段生成，批量重跑已禁用')
      return
    }
    const targets = cards.filter((c) => selected.has(c.no) && c.taskId)
    if (targets.length === 0) {
      toast.warn('选中的段还没有生成任务；先点开抽屉单独生成一次')
      return
    }
    setBusy(true)
    let ok = 0
    let failed = 0
    for (const c of targets) {
      const r = await window.dc.generation.rerun({ projectPath, id: c.taskId! })
      if (r.ok) ok++
      else failed++
    }
    setBusy(false)
    if (failed) toast.warn(`批量重跑：成功 ${ok} 段，失败 ${failed} 段`)
    else toast.ok(`已为 ${ok} 段创建重跑版本`)
    setSelected(new Set())
    void load()
  }

  const batchApprove = async (): Promise<void> => {
    const targets = cards.filter((c) => selected.has(c.no) && c.file && c.verdict !== 'pass')
    if (targets.length === 0) {
      toast.warn('选中的段里没有可审批的成片')
      return
    }
    setBusy(true)
    let ok = 0
    let failed = 0
    for (const c of targets) {
      const r = await window.dc.approval.submit({ projectPath, ...epScope, segmentNo: c.no, verdict: 'pass' })
      if (r.ok) ok++
      else failed++
    }
    setBusy(false)
    if (failed) toast.warn(`批量审批：通过 ${ok} 段，失败 ${failed} 段`)
    else toast.ok(`批量通过 ${ok} 段`)
    setSelected(new Set())
    void load()
  }

  const createBatchFromSelection = async (): Promise<void> => {
    if (selfLearn.enabled) {
      toast.warn('自学习优化开启时只支持逐段生成，建批次已禁用')
      return
    }
    if (selected.size === 0) {
      toast.warn('先勾选要生成的段')
      return
    }
    const nos = [...selected].sort((a, b) => a - b)
    const r = await window.dc.batch.create({
      projectPath,
      ...epScope,
      segmentFrom: nos[0]!,
      segmentTo: nos[nos.length - 1]!,
      ...(profileId ? { profileId } : {})
    })
    if (r.ok) {
      toast.ok(`批次已创建：${r.data.taskIds.length} 个任务（第 ${nos[0]}–${nos[nos.length - 1]} 段）`)
      setSelected(new Set())
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 有运行中/排队任务时每秒刷新一次计时显示 */
  useEffect(() => {
    const anyLive = tasks.some((t) => String(t.state) === 'running' || String(t.state) === 'queued')
    if (!anyLive) return
    const timer = window.setInterval(() => setNowTick(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [tasks])

  /**
   * 生成期间轮询任务状态（3s 一次）+ 窗口重新聚焦时补一次。
   *
   * 修的 bug：生成视频要跑几分钟，runQueue() 里 `await generation.run(...)` 只在 IPC
   * 返回后才 `load()` 一次。若这次 IPC 响应没回到渲染进程、或生成期间切走页面导致
   * 组件重挂载，界面会永远停在「生成中」计时——即便后端早已 done、视频已落盘。
   * 这里用服务端列表做兜底：轮询只拉 generation.list，检测到运行态消失就整体 load()，
   * 保证产物/费用/审批等一并刷新。
   */
  useEffect(() => {
    if (!projectPath) return
    const p = projectPath
    const scope = episodeId ? { episodeId } : {}
    let alive = true
    let inFlight = false
    let hadLive = false

    const applyRows = (rows: GenTaskLike[]): void => {
      if (!alive) return
      setTasks(rows)
      // 同步维护计时起点：只保留仍在运行/排队的任务，结束的清掉
      const KEY = 'dc-gen-started'
      let store: Record<string, number> = {}
      try {
        store = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, number>
      } catch {
        store = {}
      }
      const running = new Set(
        rows.filter((t) => String(t.state) === 'running' || String(t.state) === 'queued').map((t) => String(t.id))
      )
      for (const id of Object.keys(store)) if (!running.has(id)) delete store[id]
      for (const t of rows) {
        const id = String(t.id)
        if (!running.has(id) || store[id]) continue
        const done = Number(t.elapsedMs ?? 0)
        store[id] = Date.now() - (Number.isFinite(done) ? done : 0)
      }
      startedAtRef.current = store
      try {
        localStorage.setItem(KEY, JSON.stringify(store))
      } catch {
        // localStorage 不可用时只影响刷新后的计时
      }
    }

    const poll = async (): Promise<void> => {
      if (!alive || inFlight) return
      inFlight = true
      try {
        const r = await window.dc.generation.list({ projectPath: p, ...scope })
        if (!alive) return
        if (r.ok) {
          const rows = r.data as unknown as GenTaskLike[]
          const live = rows.some((t) => String(t.state) === 'running' || String(t.state) === 'queued')
          applyRows(rows)
          // 由「有运行态」变「无运行态」= 任务刚落定：整体刷新，拿回视频、费用、审批
          if (hadLive && !live) void loadRef.current()
          hadLive = live
        }
      } catch {
        // 单次轮询失败不打断后续轮询
      } finally {
        inFlight = false
      }
    }

    // 首次立即对齐一次，拿到真实的「是否本来就有运行态」
    void poll()
    const timer = window.setInterval(() => void poll(), 3000)
    const onFocus = (): void => void poll()
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void poll()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [projectPath, episodeId])

  /**
   * 旧模板提示词（含「> 来源：」或「## 素材定义」等说明段）会被模型当台词念出来。
   * 生成前检测到就按当前模板重新渲染一次，避免再出乱码语音。
   */
  const ensureFreshPrompt = async (no: number): Promise<string> => {
    const current = prompts[no] ?? ''
    const stale = /(^|\n)\s*>\s*来源：|##\s*素材定义|##\s*保留关系/.test(current)
    if (!stale) return current
    const list = await window.dc.prompt.list({ projectPath, ...epScope })
    const row = list.ok ? list.data.find((item) => item.no === no) : undefined
    const styleId = row?.styleId ?? 'minimax-h3'
    const rendered = await window.dc.prompt.render({ projectPath, ...epScope, styleId, no })
    if (!rendered.ok) {
      toast.error(`旧提示词重新渲染失败：${rendered.error.code}: ${rendered.error.message}`)
      return current
    }
    const fresh = await window.dc.prompt.list({ projectPath, ...epScope })
    const text = fresh.ok ? (fresh.data.find((item) => item.no === no)?.text ?? '') : ''
    if (text) {
      setPrompts((prev) => ({ ...prev, [no]: text }))
      toast.info(`第 ${no} 段提示词是旧模板，已按新六段式重新渲染`)
      return text
    }
    return current
  }

  /**
   * 生成 / 重跑：点击即跑，不弹反馈框。
   * 一律用「当前最新提示词」，所以想改内容去提示词页改完，回来点重跑即可。
   * 需要记录不满意项的场景走 openRerunDialog（抽屉里的「反馈后重跑」）。
   */
  const generateOne = async (card: SegmentCard): Promise<void> => {
    const key = `gen:${card.no}`
    if (inFlightRef.current.has(key)) return
    inFlightRef.current.add(key)
    try {
      const text = await ensureFreshPrompt(card.no)
      if (!text) {
        toast.warn('该段还没有提示词，先到「提示词」页渲染')
        return
      }
      const m = await window.dc.asset.manifest({
        projectPath,
        segmentNo: card.no,
        ...epScope,
        ...(profileId ? { profileId } : {})
      })
      if (m.ok && m.data.blocking) {
        toast.error(m.data.blocking.message)
        return
      }
      const refs = m.ok ? m.data.refs.length : 0
      if (refs === 0) {
        const go = await confirmDialog('本段没有参考图', '没有人设图/场景图，生成结果可能跑偏。仍然继续？')
        if (!go) return
      }
      // 有上一版成片时先确认提示词改过没有：没改就提示先去改，用户仍可继续重跑
      if (card.taskId) {
        const drift = await window.dc.generation.promptDrift({
          projectPath,
          ...epScope,
          segmentNo: card.no
        })
        if (drift.ok && drift.data.hasPrevious && !drift.data.changed) {
          const last = drift.data.lastVersion
          const go = await confirmDialog(
            '提示词没改过',
            `第 ${card.no} 段的提示词和上一版成片${last ? `（V${last}）` : ''}用的是同一份，直接重跑多半还是类似结果。建议先去「提示词」页改动，改完再回来重跑。`,
            { confirmText: '继续重跑', cancelText: '先去改提示词', danger: false }
          )
          if (!go) {
            location.hash = '#/prompt'
            return
          }
        }
      }
      const r = await window.dc.generation.start({
        projectPath,
        ...epScope,
        segmentNo: card.no,
        prompt: text,
        ...(profileId ? { profileId } : {})
      })
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return
      }
      const version = Number((r.data as { version?: number }).version ?? 0)
      toast.ok(
        card.taskId
          ? `第 ${card.no} 段已按最新提示词重跑${version ? `（V${version}）` : ''}`
          : `第 ${card.no} 段已加入队列`
      )
      void load()
      await runQueue()
    } finally {
      inFlightRef.current.delete(key)
    }
  }

  const openRerunDialog = (card: SegmentCard): void => {
    if (!prompts[card.no]) {
      toast.warn('该段还没有提示词，先到「提示词」页渲染')
      return
    }
    const seg = segments.find((s) => s.no === card.no)
    const shots = ((seg?.shots ?? []) as { no: number; durSec: number }[]).map((s) => ({
      no: Number(s.no),
      durSec: Number(s.durSec)
    }))
    setRerunTarget({ segmentNo: card.no, shots: shotRefsOf(shots) })
  }

  const onRerunConfirmed = async (input: {
    mode: 'ai' | 'direct'
    text: string
    feedback: {
      no: number
      issue: string
      desired?: string
      shotNo?: number | null
      atSec?: number | null
    }
  }): Promise<void> => {
    const target = rerunTarget
    setRerunTarget(null)
    if (!target) return
    const prompt = input.mode === 'ai' ? input.text : (prompts[target.segmentNo] ?? '')
    if (!prompt) {
      toast.warn('该段还没有提示词，先去「提示词」页渲染')
      return
    }
    // 直接重抽：提示词不变，只把反馈落库
    if (input.mode === 'direct') {
      const rec = await window.dc.prompt.recordRerun({
        projectPath,
        ...epScope,
        ...input.feedback,
        accepted: false,
        promptBefore: prompt,
        promptAfter: prompt
      })
      if (!rec.ok) {
        toast.error(`${rec.error.code}: ${rec.error.message}`)
        return
      }
    }
    const r = await window.dc.generation.start({
      projectPath,
      ...epScope,
      segmentNo: target.segmentNo,
      prompt,
      ...(profileId ? { profileId } : {})
    })
    if (r.ok) {
      toast.ok(`第 ${target.segmentNo} 段已按${input.mode === 'ai' ? ' AI 修改稿' : '原提示词'}加入队列`)
      void load()
      // 单段生成入队后立即开跑：否则任务只会停在「排队中」，RunningHub 后台看不到任务
      await runQueue()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const approveOne = async (card: SegmentCard): Promise<void> => {
    const key = `approve:${card.no}`
    if (inFlightRef.current.has(key)) return
    inFlightRef.current.add(key)
    try {
      const r = await window.dc.approval.submit({ projectPath, ...epScope, segmentNo: card.no, verdict: 'pass' })
      if (r.ok) {
        toast.ok(`第 ${card.no} 段已通过`)
        void load()
      } else toast.error(`${r.error.code}: ${r.error.message}`)
    } finally {
      inFlightRef.current.delete(key)
    }
  }

  const retryOne = async (card: SegmentCard): Promise<void> => {
    if (!card.taskId) return
    const key = `retry:${card.taskId}`
    if (inFlightRef.current.has(key)) return
    inFlightRef.current.add(key)
    try {
      const r = await window.dc.generation.retry({ projectPath, id: card.taskId })
      if (r.ok) {
        toast.ok(`第 ${card.no} 段已重新入队`)
        void load()
        // 重试只把状态改回 queued；不接着跑队列的话任务会一直停在「排队中」，
        // RunningHub 后台照样查无记录（和点「生成」后必须 runQueue 是同一个道理）。
        await runQueue()
      } else toast.error(`${r.error.code}: ${r.error.message}`)
    } finally {
      inFlightRef.current.delete(key)
    }
  }

  const cancelOne = async (card: SegmentCard): Promise<void> => {
    if (!card.taskId) return
    const key = `cancel:${card.taskId}`
    if (inFlightRef.current.has(key)) return
    inFlightRef.current.add(key)
    try {
      const go = await confirmDialog(
        '中断生成',
        '中断会立即停止本地队列，之后不再落库、不再记账。\n\n注意：已经提交到 RunningHub 的远程任务无法退款，仍会在远端继续执行到结束；已中断的卡片可稍后重试。'
      )
      if (!go) return
      const r = await window.dc.generation.cancel({ projectPath, id: card.taskId })
      if (r.ok) {
        toast.ok(`第 ${card.no} 段已中断`)
        void load()
      } else toast.error(`${r.error.code}: ${r.error.message}`)
    } finally {
      inFlightRef.current.delete(key)
    }
  }

  const saveCapability = async (p: Profile): Promise<void> => {
    const edit = caps[p.id]
    if (!edit) return
    const r = await window.dc.workflow.setCapability({
      projectPath,
      id: p.id,
      capability: {
        maxImages: Number(edit.maxImages),
        maxAudioClips: Number(edit.maxAudioClips),
        maxAudioSeconds: Number(edit.maxAudioSeconds)
      }
    })
    if (r.ok) {
      toast.ok(`已保存「${p.name}」能力：${edit.maxImages} 图 / ${edit.maxAudioClips} 音 / ${edit.maxAudioSeconds}s`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 打开复盘抽屉：先抽帧 + VLM，成功后展示建议；失败保留抽屉并显示原因。 */
  const openSelfLearnReview = async (segmentNo: number, videoPath: string): Promise<void> => {
    if (!selfLearn.enabled) return
    const prompt = prompts[segmentNo] ?? ''
    if (!canReviewSegment({ enabled: selfLearn.enabled, file: videoPath, prompt })) {
      toast.warn('该段缺成片或提示词，跳过自学习复盘')
      return
    }
    setReview({
      segmentNo,
      videoPath,
      prompt,
      loading: true,
      error: null,
      frames: [],
      summary: '',
      suggestions: [],
      selected: new Set()
    })
    const r = await window.dc.selfLearn.review({
      projectPath,
      ...epScope,
      segmentNo,
      videoPath,
      prompt
    })
    setReview((cur) => {
      if (!cur || cur.segmentNo !== segmentNo) return cur
      if (!r.ok) return { ...cur, loading: false, error: `${r.error.code}: ${r.error.message}` }
      return {
        ...cur,
        loading: false,
        frames: r.data.frames,
        summary: r.data.summary,
        suggestions: r.data.suggestions
      }
    })
  }

  const toggleSuggestion = (id: string): void => {
    setReview((cur) => {
      if (!cur) return cur
      const next = new Set(cur.selected)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return { ...cur, selected: next }
    })
  }

  const applySelfLearnReview = async (): Promise<void> => {
    if (!review) return
    if (review.selected.size === 0) {
      toast.warn('先勾选要应用的建议')
      return
    }
    setReviewApplying(true)
    const r = await window.dc.selfLearn.apply({
      projectPath,
      ...epScope,
      segmentNo: review.segmentNo,
      suggestions: review.suggestions,
      selectedIds: [...review.selected],
      savePrompt: true
    })
    setReviewApplying(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    const applied = r.data.applied.filter((item) => item.status === 'applied').length
    const manual = r.data.applied.filter((item) => item.status === 'manual').length
    const recorded = r.data.applied.filter((item) => item.status === 'recorded').length
    toast.ok(
      `已应用 ${applied} 条${manual ? `，${manual} 条转人工提示` : ''}${recorded ? `，${recorded} 条参数建议仅记录` : ''}${
        r.data.newRev ? `；提示词已存 rev${r.data.newRev}` : ''
      }`
    )
    setReview(null)
    void load()
  }

  const runQueue = async (): Promise<void> => {
    // 以服务端列表为准：入队后立刻跑也能拿到刚创建的任务
    const before = await window.dc.generation.list({ projectPath, ...epScope })
    const queued = before.ok ? before.data.filter((task) => task.state === 'queued') : []
    if (selfLearn.enabled && queued.length > 1) {
      toast.warn(`自学习模式一次只能生成一段：当前排队 ${queued.length} 个任务，请先取消多余任务`)
      return
    }
    setBusy(true)
    const r = await window.dc.generation.run({ projectPath, ...epScope })
    setBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    toast.ok(`队列执行：${r.data.processed} 个，失败 ${r.data.failed}${r.data.cancelled ? `，中断 ${r.data.cancelled}` : ''}`)
    void load()
    if (
      shouldAutoReview({ enabled: selfLearn.enabled, queuedCount: queued.length, processed: r.data.processed }) &&
      r.data.failed === 0 &&
      queued[0]
    ) {
      const after = await window.dc.generation.list({ projectPath, ...epScope })
      const done = after.ok ? after.data.find((task) => task.id === queued[0]!.id) : undefined
      if (done && done.state === 'done' && done.file) {
        void openSelfLearnReview(done.segmentNo, done.file)
      }
    }
  }

  const openFile = async (file: string): Promise<void> => {
    const r = await window.dc.generation.openPath({ projectPath, relPath: file })
    if (!r.ok) toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 展开并滚动到「工作流档案与导入」，让用户一眼看到导入入口 */
  const openProfileImport = (): void => {
    const el = profileImportRef.current
    if (!el) return
    el.open = true
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  /** 在资源管理器里打开（文件则定位、目录则直接打开） */
  const revealPath = async (relPath: string, missingHint?: string): Promise<void> => {
    const r = await window.dc.app.revealPath({ projectPath, relPath })
    if (!r.ok) toast.error(missingHint ?? `${r.error.code}: ${r.error.message}`)
  }

  /** 本集成片目录：生成/第NN集（没有文件时提示先去生成） */
  const openEpisodeFolder = async (): Promise<void> => {
    const epNo = scope.currentEpisode?.no ?? 1
    const rel = `生成/第${String(epNo).padStart(2, '0')}集`
    const r = await window.dc.app.revealPath({ projectPath, relPath: rel })
    if (r.ok) return
    if (r.error.code === 'NOT_FOUND') {
      toast.warn(`还没有成片目录：${rel}（先跑一段生成）`)
      return
    }
    toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const saveCost = async (): Promise<void> => {
    const r = await window.dc.cost.setEstimate({ projectPath, perTask: Number(perTask), budget: Number(budget) })
    if (r.ok) {
      setCost(r.data)
      toast.ok('成本设置已保存')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const runPreflight = async (): Promise<void> => {
    const nos = selected.size ? [...selected] : visible.map((c) => c.no)
    const r = await window.dc.preflight.check({
      projectPath,
      ...epScope,
      segmentFrom: Math.min(...nos),
      segmentTo: Math.max(...nos),
      ...(profileId ? { profileId } : {})
    })
    if (r.ok) {
      setPreflight(r.data)
      toast.ok(`预检：${r.data.errors} error / ${r.data.warnings} warn`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const toggleBatch = async (b: { id: string; state: string }): Promise<void> => {
    const fn = b.state === 'paused' ? window.dc.batch.resume : window.dc.batch.pause
    const r = await fn({ projectPath, id: b.id })
    if (r.ok) void load()
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const recover = async (): Promise<void> => {
    const r = await window.dc.generation.recover({ projectPath })
    if (r.ok) {
      toast.ok(`已回收 ${r.data.interrupted} 个中断任务`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const addRemote = async (): Promise<void> => {
    setBusy(true)
    const r = await window.dc.workflow.importRemote({ projectPath, name: name.trim() || 'H3 工作流', workflowId: workflowId.trim() })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已从 RunningHub 拉取：文本 ${r.data.summary.text} / 图 ${r.data.summary.image} / 音 ${r.data.summary.audio}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const addFromFile = async (): Promise<void> => {
    setBusy(true)
    const r = await window.dc.workflow.importPath({
      projectPath,
      name: name.trim() || 'H3 工作流',
      workflowId: workflowId.trim(),
      filePath: graphFile.trim()
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已导入：文本 ${r.data.summary.text} / 图 ${r.data.summary.image} / 音 ${r.data.summary.audio}`)
      setGraphFile('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const addJson = async (): Promise<void> => {
    setBusy(true)
    const r = await window.dc.workflow.import({ projectPath, name: name.trim(), workflowId: workflowId.trim(), graphJson })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已导入：文本 ${r.data.summary.text} / 图 ${r.data.summary.image} / 音 ${r.data.summary.audio}`)
      setName('')
      setWorkflowId('')
      setGraphJson('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const ocrCheck = async (): Promise<void> => {
    const r = await window.dc.qc.ocrCheck({ projectPath, json: ocrJson })
    if (r.ok) {
      setOcrResult({ subtitleCount: r.data.subtitleCount, overlayCount: r.data.overlayCount })
      toast.ok(`字幕 ${r.data.subtitleCount} / 画面文字 ${r.data.overlayCount}`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const faceCheck = async (): Promise<void> => {
    const r = await window.dc.qc.faceCheck({ projectPath, json: faceJson })
    if (r.ok) {
      setFaceResult(r.data)
      toast.ok(`人脸检查：${r.data.checked} 个样本，${r.data.flagged} 段可疑`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const loadBoardShots = async (): Promise<void> => {
    if (!projectPath) return
    setBoardLoading(true)
    const r = await window.dc.storyboardFrame.listEnabled({ projectPath, ...epScope })
    setBoardLoading(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    // 只列「已启用分镜图且还没单独出片」的镜头
    setBoardShots((r.data as ShotBoardShotView[]).filter((shot) => !shot.generated))
  }

  const openBoardShots = (): void => {
    setBoardOpen(true)
    void loadBoardShots()
  }

  const startShotNow = async (shot: ShotBoardShotView): Promise<void> => {
    if (!shot.pickedPath) {
      toast.warn('该镜头还没有确认分镜图：先到提示词页生成并「确认使用」')
      return
    }
    const key = `shot:${shot.shotId}`
    if (inFlightRef.current.has(key)) return
    inFlightRef.current.add(key)
    setBoardBusyId(shot.shotId)
    try {
      const r = await window.dc.generation.startShot({
        projectPath,
        shotId: shot.shotId,
        ...(profileId ? { profileId } : {})
      })
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return
      }
      const version = Number((r.data as { version?: number }).version ?? 0)
      toast.ok(
        `已加入队列：第 ${shot.segmentNo} 段镜 ${shot.shotNo}${version ? `（V${version}）` : ''}，产物到 生成/第NN集/分镜/`
      )
      void load()
      void loadBoardShots()
      await runQueue()
    } finally {
      setBoardBusyId(null)
      inFlightRef.current.delete(key)
    }
  }

  return (
    <>
      <section className="panel">
        <div className="page-head">
          <div className="row" style={{ gap: 12 }}>
            <h2>生成</h2>
            <Select
              value={profileId}
              onChange={(e) => {
                const next = e.target.value
                setProfileId(next)
                localStorage.setItem(PROFILE_KEY, next)
                void load(next)
              }}
              style={{ minWidth: 210 }}
              aria-label="工作流档案"
            >
              {profiles.length === 0 ? <option value="">（还没有工作流档案）</option> : null}
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}（图 {p.summary.image} / 音 {p.summary.audio}）
                </option>
              ))}
            </Select>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <Button
              type="button"
              variant="primary"
              onClick={() => void createBatchFromSelection()}
              disabled={busy || batchEntryDisabled(selfLearn.enabled)}
              title={selfLearn.enabled ? '自学习优化开启时只支持逐段生成，批量入口已禁用' : undefined}
            >
              建批次生成
            </Button>
            <Button
              type="button"
              onClick={openBoardShots}
              disabled={busy}
              data-shot-board-entry
              title="列出已开启分镜图、还没单独出片的镜头，按单镜头生成"
            >
              生成分镜镜头
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => void openEpisodeFolder()}
              data-open-folder
              title="在资源管理器里打开本集成片目录（生成/第NN集）"
            >
              打开成片文件夹
            </Button>
          </div>
        </div>

        {profiles.length === 0 ? (
          <div className="callout callout-warn" role="status" style={{ marginBottom: 10 }}>
            <span className="wall-warn">本项目还没有工作流档案，点了也提交不到 RunningHub</span>
            <Button type="button" size="sm" onClick={openProfileImport} data-open-profile-import>
              导入工作流档案
            </Button>
          </div>
        ) : null}

        <div className="wall-head toolbar-sticky">
          <Chips
            value={filter}
            options={SEG_FILTERS}
            onChange={(v) => {
              setFilter(v)
              setPage(1)
            }}
          />
          <Input
            placeholder="搜段号，如 37"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
            style={{ width: 150, flex: 'none', minWidth: 120 }}
          />
          <span className="wall-summary num">
            共 {stats.total} 段 · 当前筛选 {filtered.length} 段
          </span>
        </div>

        {selfLearn.enabled ? (
          <div className="selflearn-banner callout callout-info">
            <Tag tone="ok" dot>
              自学习优化
            </Tag>
            <span className="num">
              一次只生成一段：批量/全片入口已禁用，单段出片后 AI 自动看片复盘。已确认经验 {selfLearn.lessons.length} 条。
            </span>
          </div>
        ) : null}

        {selected.size > 0 ? (
          <div className="batchbar">
            已选 <b className="num">{selected.size}</b> 段
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void batchRerun()}
              disabled={busy || batchEntryDisabled(selfLearn.enabled)}
              title={selfLearn.enabled ? '自学习优化开启时只支持逐段生成，批量重跑已禁用' : undefined}
            >
              批量重跑
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => void batchApprove()} disabled={busy}>
              批量审批
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={toggleAllVisible}>
              全选本页
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
              取消选择
            </Button>
          </div>
        ) : null}

        {cards.length === 0 ? (
          <EmptyState title="还没有分段" hint="先到「分镜」页生成分段，再回到这里出片。" />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="当前筛选下没有段"
            hint="换个状态筛选，或清空段号搜索。"
            action={
              <Button
                type="button"
                onClick={() => {
                  setFilter('all')
                  setQuery('')
                }}
              >
                清除筛选
              </Button>
            }
          />
        ) : (
          <>
            <div className="wall">
              {visible.map((card) => (
                <SegmentTile
                  key={card.no}
                  card={card}
                  selected={selected.has(card.no)}
                  hovered={hoverNo === card.no}
                  onHover={setHoverNo}
                  onToggle={() => toggleSelect(card.no)}
                  onOpen={() => setOpenNo(card.no)}
                  onRetry={() => void retryOne(card)}
                  onGenerate={() => void generateOne(card)}
                  onCancel={() => void cancelOne(card)}
                  liveElapsedMs={
                    card.state === 'running' && card.taskId && startedAtRef.current[card.taskId]
                      ? nowTick - startedAtRef.current[card.taskId]!
                      : null
                  }
                  missingRefs={(refsCount[card.no] ?? 0) === 0}
                  strippedShots={card.strippedShots ?? 0}
                  allStripped={card.allShotsStripped === true}
                  ttsCount={ttsBySeg[card.no]?.length ?? 0}
                />
              ))}
            </div>
            <Pager
              page={page}
              total={filtered.length}
              size={size}
              sizes={PAGE_SIZES}
              onPage={setPage}
              onSize={(s) => {
                setSize(s)
                setPage(1)
              }}
            />
          </>
        )}
      </section>

      <Drawer
        open={openNo !== null && openCard !== undefined}
        title={openCard ? `段 ${String(openCard.no).padStart(2, '0')}` : ''}
        badge={openCard ? <span className={`badge ${STATE_BADGE[openCard.state]}`}>{STATE_LABEL[openCard.state]}</span> : null}
        onClose={() => setOpenNo(null)}
        footer={
          openCard ? (
            <>
              <Button
                type="button"
                variant="primary"
                onClick={() => void approveOne(openCard)}
                disabled={!openCard.file || openCard.verdict === 'pass'}
              >
                通过
              </Button>
              {openCard.state === 'running' ? (
                <Button type="button" variant="ghost" onClick={() => void cancelOne(openCard)}>
                  中断
                </Button>
              ) : null}
              <Button
                type="button"
                onClick={() => {
                  setOpenNo(null)
                  void generateOne(openCard)
                }}
                disabled={openCard.state === 'running'}
              >
                直接重跑
              </Button>
              <Button type="button" variant="ghost" onClick={() => openRerunDialog(openCard)}>
                反馈后重跑
              </Button>
              {selfLearn.enabled ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => openCard.file && void openSelfLearnReview(openCard.no, openCard.file)}
                  disabled={!openCard.file}
                >
                  AI 看片复盘
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                onClick={() => openCard.file && void openFile(openCard.file)}
                disabled={!openCard.file}
              >
                打开视频
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => openCard.file && void revealPath(openCard.file)}
                disabled={!openCard.file}
                data-open-folder
                title="在资源管理器里定位这条成片"
              >
                打开文件夹
              </Button>
            </>
          ) : null
        }
      >
        {openCard ? (
          <>
            <div>
              <div className="section-title">成片预览</div>
              {openCard.file ? (
                <video
                  src={mediaUrl(openCard.file)}
                  controls
                  preload="metadata"
                  style={{ width: '100%', borderRadius: 10, background: '#000', display: 'block' }}
                />
              ) : (
                <p className="inline-note">该段还没有成片。选好工作流后点底部「重跑」会先入队。</p>
              )}
            </div>
            {(ttsBySeg[openCard.no]?.length ?? 0) > 0 ? (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'rgba(245, 158, 11, 0.10)',
                  border: '1px solid rgba(245, 158, 11, 0.35)'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <div className="section-title" style={{ margin: 0 }}>
                    后期 TTS 配音文案（{ttsBySeg[openCard.no]!.length} 句）
                  </div>
                  <span className="spacer" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      const text = ttsBySeg[openCard.no]!.map((l) => l.text).join('\n')
                      void copyClipboardText(text).then((ok) =>
                        ok ? toast.ok('已复制本段旁白/心声纯文案') : toast.error('复制失败')
                      )
                    }}
                  >
                    复制纯文案
                  </Button>
                </div>
                <p className="inline-note" style={{ margin: '0 0 6px' }}>
                  本段旁白/心声采用纯画面出片（视频不出人声），请用下面文案自行 TTS 配音：
                </p>
                <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
                  {ttsBySeg[openCard.no]!.map((item, idx) => (
                    <li key={idx} style={{ fontSize: 13, lineHeight: 1.5, userSelect: 'text' }}>
                      <strong style={{ marginRight: 6 }}>
                        [{item.kind === 'vo' ? '旁白' : `心声·${item.speaker}`} · 镜{item.shotNo} {item.startSec}–{item.endSec}s]
                      </strong>
                      <span>{item.text}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div>
              <div className="section-title">提示词</div>
              <div className="prompt-box">{prompts[openCard.no] || '该段还没有提示词；先到「提示词」页渲染。'}</div>
            </div>
            <div>
              <div className="section-title">参考图（{drawerRefs.length}）</div>
              {drawerLoading ? (
                <p className="inline-note">读取中…</p>
              ) : drawerRefs.length === 0 ? (
                <p className="inline-note">该段还没有绑定参考图；到「资产」页绑定后再出片。</p>
              ) : (
                <div className="refs">
                  {drawerRefs.map((r) =>
                    r.exists ? (
                      <div key={r.order} className="ref" title={`@图片${r.order} ${r.name}`}>
                        <img src={mediaUrl(r.path)} alt={`@图片${r.order} ${r.name}`} loading="lazy" />
                      </div>
                    ) : (
                      <div key={r.order} className="ref">
                        @图片{r.order} 缺图
                      </div>
                    )
                  )}
                </div>
              )}
            </div>
            <dl className="kv">
              <dt>版本</dt>
              <dd>
                {openCard.version ? `V${openCard.version}` : '—'}
                {openCard.versionCount > 1 ? ` · 共 ${openCard.versionCount} 版` : ''}
              </dd>
              <dt>时长</dt>
              <dd>{fmtDur(openCard.durSec)}</dd>
              <dt>耗时</dt>
              <dd>{openCard.elapsedMs ? `${(openCard.elapsedMs / 1000).toFixed(1)}s` : '—'}</dd>
              <dt>任务号</dt>
              <dd title={openCard.taskId ?? ''}>{openCard.taskId ? openCard.taskId.slice(0, 18) : '—'}</dd>
              <dt>平台任务号</dt>
              <dd title={openCard.remoteTaskId ?? ''}>{openCard.remoteTaskId ?? '—'}</dd>
              <dt>花费</dt>
              <dd>{costBySeg[openCard.no] ? `${costBySeg[openCard.no]} ${costUnit}`.trim() : '—'}</dd>
              <dt>失败原因</dt>
              <dd>
                {openCard.state === 'failed' ? (
                  <span className="inline-error">
                    {failureReason(openCard.errorCode, openCard.errorMessage)}
                    {openCard.note ? `（审批：${openCard.note}）` : ''}
                  </span>
                ) : (
                  '—'
                )}
              </dd>
              {openCard.state === 'failed' && openCard.rawError ? (
                <>
                  <dt>上游原始响应</dt>
                  <dd><pre className="inline-note" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: 160, overflow: 'auto' }}>{openCard.rawError}</pre></dd>
                </>
              ) : null}
            </dl>
            <div>
              <div className="section-title">版本历史（{drawerVersions.length}）</div>
              {drawerVersions.length === 0 ? (
                <p className="inline-note">还没有出过片。</p>
              ) : (
                <ul className="issue-list">
                  {drawerVersions.map((v) => (
                    <li key={v.version}>
                      V{v.version} · {(v.bytes / 1024 / 1024).toFixed(2)}MB ·{' '}
                      <a
                        className="link"
                        href="#"
                        onClick={(e) => {
                          e.preventDefault()
                          void openFile(v.file)
                        }}
                      >
                        打开
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {openCard.state === 'failed' && openCard.taskId ? (
              <Button type="button" variant="ghost" onClick={() => void retryOne(openCard)}>
                原地重试这一段
              </Button>
            ) : null}
          </>
        ) : null}
      </Drawer>

      <Drawer
        open={review !== null}
        wide
        title={review ? `自学习复盘 · 段 ${String(review.segmentNo).padStart(2, '0')}` : ''}
        badge={review ? <Tag tone="ok">建议 {review.suggestions.length}</Tag> : null}
        onClose={() => setReview(null)}
        footer={
          review ? (
            <>
              <Button
                type="button"
                variant="primary"
                onClick={() => void applySelfLearnReview()}
                disabled={reviewApplying || review.loading || review.selected.size === 0}
              >
                应用选中（{review.selected.size}）
              </Button>
              <Button type="button" variant="ghost" onClick={() => setReview(null)}>
                关闭
              </Button>
            </>
          ) : null
        }
      >
        {review ? (
          <>
            {review.loading ? <p className="inline-note">正在抽 5 帧并请 AI 看片复盘…</p> : null}
            {review.error ? <p className="inline-error">{review.error}</p> : null}
            {review.frames.length > 0 ? (
              <div>
                <div className="section-title">成片抽帧</div>
                <div className="selflearn-frames">
                  {review.frames.map((frame) => (
                    <figure key={frame}>
                      <img src={mediaUrl(frame)} alt={frame.split('/').pop() ?? frame} loading="lazy" />
                      <figcaption>{frame.split('/').pop()}</figcaption>
                    </figure>
                  ))}
                </div>
              </div>
            ) : null}
            {review.summary ? (
              <div>
                <div className="section-title">一句话总结</div>
                <p className="selflearn-summary">{review.summary}</p>
              </div>
            ) : null}
            {review.suggestions.length > 0 ? (
              <div>
                <div className="section-title">优化建议（勾选后点「应用选中」，不勾不落库）</div>
                <div className="selflearn-suggestions">
                  {review.suggestions.map((suggestion) => (
                    <label
                      key={suggestion.id}
                      className={review.selected.has(suggestion.id) ? 'selflearn-card on' : 'selflearn-card'}
                    >
                      <input
                        type="checkbox"
                        checked={review.selected.has(suggestion.id)}
                        onChange={() => toggleSuggestion(suggestion.id)}
                      />
                      <div className="selflearn-card-body">
                        <div className="selflearn-card-head">
                          <Tag tone={SUGGESTION_TYPE_TONE[suggestion.type]}>{SUGGESTION_TYPE_LABEL[suggestion.type]}</Tag>
                          <strong>{suggestion.title || '（未命名建议）'}</strong>
                        </div>
                        {suggestion.problem ? (
                          <p>
                            <b>问题：</b>
                            {suggestion.problem}
                          </p>
                        ) : null}
                        {suggestion.fix ? (
                          <p>
                            <b>修复：</b>
                            {suggestion.fix}
                          </p>
                        ) : null}
                        {suggestion.type === 'prompt' && suggestion.revisedPrompt ? (
                          <details>
                            <summary>预览修订版提示词</summary>
                            <div className="prompt-box">{suggestion.revisedPrompt}</div>
                          </details>
                        ) : null}
                      </div>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}
            {!review.loading && !review.error && review.suggestions.length === 0 ? (
              <p className="inline-note">AI 这次没有给出可执行建议。</p>
            ) : null}
          </>
        ) : null}
      </Drawer>

      <Drawer
        open={boardOpen}
        wide
        title="生成分镜镜头"
        badge={<Tag tone="warn">待生成 {boardShots.length}</Tag>}
        onClose={() => setBoardOpen(false)}
        footer={
          <Button type="button" variant="ghost" onClick={() => void loadBoardShots()} disabled={boardLoading}>
            {boardLoading ? '刷新中…' : '刷新列表'}
          </Button>
        }
      >
        <p className="inline-note">
          这些镜头已开启分镜图，会从所属段剥离、单独生成；产物落在 生成/第NN集/分镜/段SS-镜X-Vn.mp4。
        </p>
        {boardLoading ? (
          <p className="inline-note">读取中…</p>
        ) : boardShots.length === 0 ? (
          <p className="inline-note">
            没有待生成的分镜镜头：先到提示词页给某个镜头开启分镜图并「确认使用」，或已单独出片。
          </p>
        ) : (
          <ul className="sb-shot-list">
            {boardShots.map((shot) => (
              <li key={shot.shotId} className="sb-shot-row" data-board-shot={shot.shotId}>
                <div className="sb-shot-thumb">
                  {shot.pickedPath ? (
                    <img src={mediaUrl(shot.pickedPath)} alt={`第 ${shot.segmentNo} 段镜 ${shot.shotNo} 分镜图`} loading="lazy" />
                  ) : (
                    <span className="muted small">未确认</span>
                  )}
                </div>
                <div className="sb-shot-meta">
                  <strong>
                    段 {String(shot.segmentNo).padStart(2, '0')} · 镜 {shot.shotNo}
                  </strong>
                  <span className="muted">
                    {shot.size || '未填景别'} · {shot.durSec}s
                  </span>
                  <span className="sb-shot-visual">{shot.visual}</span>
                  {!shot.pickedPath ? <span className="issue-warn">还没有确认分镜图</span> : null}
                </div>
                <Button
                  type="button"
                  variant="primary"
                  disabled={!shot.pickedPath || boardBusyId !== null}
                  onClick={() => void startShotNow(shot)}
                >
                  {boardBusyId === shot.shotId ? '入队中…' : '单独生成'}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Drawer>

      <RerunFeedbackDialog
        open={rerunTarget !== null}
        target={rerunTarget}
        projectPath={projectPath}
        {...(episodeId ? { episodeId } : {})}
        onClose={() => setRerunTarget(null)}
        onConfirmed={onRerunConfirmed}
      />

      <div className="generate-drawers">
      <details className="panel details-panel" ref={profileImportRef} id="profile-import">
        <summary>
          工作流档案与导入
          <span className="details-count num">{profiles.length} 个档案</span>
        </summary>
        <div className="row">
          <Input placeholder="档案名（如 H3 标准）" value={name} onChange={(e) => setName(e.target.value)} />
          <Input placeholder="workflowId" value={workflowId} onChange={(e) => setWorkflowId(e.target.value)} />
        </div>
        <textarea
          className="prompt-editor"
          rows={5}
          placeholder='{"3":{"class_type":"CLIPTextEncode","inputs":{"text":"..."}}}'
          value={graphJson}
          onChange={(e) => setGraphJson(e.target.value)}
        />
        <div className="row">
          <Input
            placeholder="或填工作流 JSON 文件绝对路径（支持 ComfyUI UI/API 两种格式）"
            value={graphFile}
            onChange={(e) => setGraphFile(e.target.value)}
            style={{ minWidth: 320 }}
          />
          <Button type="button" variant="ghost" onClick={() => void addFromFile()} disabled={busy || !graphFile.trim()}>
            从文件导入
          </Button>
        </div>
        <div className="row">
          <Button type="button" onClick={() => void addJson()} disabled={busy || !graphJson.trim()}>
            导入档案
          </Button>
          <Button type="button" variant="ghost" onClick={() => void addRemote()} disabled={busy || !workflowId.trim()}>
            从 RunningHub 拉取 JSON
          </Button>
          <Button type="button" variant="ghost" onClick={() => void recover()} disabled={busy}>
            恢复中断任务
          </Button>
          <Button type="button" variant="ghost" onClick={() => void runQueue()} disabled={busy}>
            运行队列
          </Button>
        </div>
        {profiles.length === 0 ? (
          <p className="muted">还没有工作流档案：导入一个 API JSON 后，生成调度会用到它。</p>
        ) : (
          profiles.map((p) => (
            <div key={p.id} className="panel-inner" style={{ marginTop: 10 }}>
              <h3>
                {p.name} · {p.workflowId}
              </h3>
              <p className="muted">
                槽位：文本 {p.summary.text} / 图 {p.summary.image} / 音 {p.summary.audio}
              </p>
              {p.summary.audio === 0 ? <p className="issue-warn">该工作流无音频槽位：参考音频不会注入，本段无声纹参考。</p> : null}
              <div className="row">
                <span className="muted">能力上限（导入时按模型名自动填，可改）</span>
                <Input
                  value={caps[p.id]?.maxImages ?? String(p.capability?.maxImages ?? 9)}
                  onChange={(e) =>
                    setCaps((prev) => ({
                      ...prev,
                      [p.id]: { ...(prev[p.id] ?? { maxImages: '', maxAudioClips: '', maxAudioSeconds: '' }), maxImages: e.target.value }
                    }))
                  }
                  style={{ maxWidth: 64 }}
                  aria-label={`${p.name} 参考图上限`}
                />
                <span className="muted">图</span>
                <Input
                  value={caps[p.id]?.maxAudioClips ?? String(p.capability?.maxAudioClips ?? 3)}
                  onChange={(e) =>
                    setCaps((prev) => ({
                      ...prev,
                      [p.id]: { ...(prev[p.id] ?? { maxImages: '', maxAudioClips: '', maxAudioSeconds: '' }), maxAudioClips: e.target.value }
                    }))
                  }
                  style={{ maxWidth: 64 }}
                  aria-label={`${p.name} 参考音频条数上限`}
                />
                <span className="muted">条</span>
                <Input
                  value={caps[p.id]?.maxAudioSeconds ?? String(p.capability?.maxAudioSeconds ?? 15)}
                  onChange={(e) =>
                    setCaps((prev) => ({
                      ...prev,
                      [p.id]: { ...(prev[p.id] ?? { maxImages: '', maxAudioClips: '', maxAudioSeconds: '' }), maxAudioSeconds: e.target.value }
                    }))
                  }
                  style={{ maxWidth: 64 }}
                  aria-label={`${p.name} 参考音频秒数上限`}
                />
                <span className="muted">s</span>
                <Button type="button" variant="ghost" onClick={() => void saveCapability(p)} disabled={busy}>
                  保存能力
                </Button>
              </div>
              <ul>
                {p.slots.map((s) => (
                  <li key={`${s.nodeId}-${s.fieldName}`}>
                    #{s.nodeId} {s.classType} · {s.fieldName} → {s.mediaType}{s.unit ? `(${s.unit})` : ''}
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </details>

      <details className="panel details-panel">
        <summary>
          批次与成本
          <span className="details-count num">已完成 {cost?.tasks ?? 0} 个任务</span>
        </summary>
        <div className="row">
          <Button type="button" variant="ghost" onClick={() => void runPreflight()} disabled={busy}>
            预检（选中段优先）
          </Button>
          <span className="muted">已完成 {cost?.tasks ?? 0} 个任务</span>
          {Object.entries(cost?.totals ?? {}).map(([unit, amount]) => (
            <span key={unit}>
              {unit}: {amount}
            </span>
          ))}
          <Input value={perTask} onChange={(e) => setPerTask(e.target.value)} style={{ maxWidth: 90 }} placeholder="单任务预估" />
          <Input value={budget} onChange={(e) => setBudget(e.target.value)} style={{ maxWidth: 90 }} placeholder="预算上限" />
          <Button type="button" variant="ghost" onClick={() => void saveCost()}>
            保存
          </Button>
        </div>
        {cost?.exceeded ? <p className="issue-warn">已超出预算上限，请检查批次成本。</p> : null}
        {preflight ? (
          <div className="panel-inner">
            <h3>
              预检结果：{preflight.errors} error / {preflight.warnings} warn {preflight.canProceed ? '（可继续）' : '（有阻断项）'}
            </h3>
            <ul className="issue-list">
              {preflight.issues.map((i, k) => (
                <li key={k} className={`issue-${i.level}`}>
                  [{i.level}] {i.code} — {i.message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {visibleBatches.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>范围</th>
                <th>状态</th>
                <th>进度</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {visibleBatches.map((b) => (
                <tr key={b.id}>
                  <td>
                    {b.from}–{b.to}
                  </td>
                  <td>{b.state}</td>
                  <td className="muted">
                    完成 {b.progress.done ?? 0}/{b.progress.total ?? 0}，失败 {b.progress.failed ?? 0}
                  </td>
                  <td>
                    <Button type="button" variant="ghost" onClick={() => void toggleBatch(b)}>
                      {b.state === 'paused' ? '继续' : '暂停'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">还没有批次。</p>
        )}
      </details>

      <details className="panel details-panel">
        <summary>
          质检与审计
          <span className="details-count num">{audits.length} 条记录</span>
        </summary>
        <h3 className="subtitle">字幕/文字检测（OCR 结果 JSON）</h3>
        <textarea
          className="prompt-editor"
          rows={3}
          placeholder='{"frames":[{"width":1920,"height":1080,"time":1,"boxes":[{"text":"字幕","x":0,"y":1000,"width":300,"height":60}]}]}'
          value={ocrJson}
          onChange={(e) => setOcrJson(e.target.value)}
        />
        <div className="row">
          <Button type="button" onClick={() => void ocrCheck()} disabled={busy || !ocrJson.trim()}>
            检测
          </Button>
          {ocrResult ? (
            <span className="muted">
              字幕 {ocrResult.subtitleCount} / 画面文字 {ocrResult.overlayCount}
            </span>
          ) : null}
        </div>
        <h3 className="subtitle">人脸一致性（references/samples JSON）</h3>
        <textarea
          className="prompt-editor"
          rows={3}
          placeholder='{"references":[{"character":"小明","embedding":[1,0,0]}],"samples":[{"segmentNo":1,"character":"小明","embedding":[0.9,0.1,0]}]}'
          value={faceJson}
          onChange={(e) => setFaceJson(e.target.value)}
        />
        <div className="row">
          <Button type="button" onClick={() => void faceCheck()} disabled={busy || !faceJson.trim()}>
            检查
          </Button>
          {faceResult ? (
            <span className="muted">
              样本 {faceResult.checked} / 可疑 {faceResult.flagged} 段
            </span>
          ) : null}
        </div>
        <h3 className="subtitle">审计日志</h3>
        {audits.length === 0 ? (
          <p className="muted">暂无记录。</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>时间</th>
                <th>动作</th>
                <th>对象</th>
              </tr>
            </thead>
            <tbody>
              {audits.slice(0, 20).map((a) => (
                <tr key={a.id}>
                  <td className="muted">{a.at.slice(0, 19).replace('T', ' ')}</td>
                  <td>{a.action}</td>
                  <td className="muted">{a.target ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </details>
      </div>
    </>
  )
}

function SegmentTile({
  card,
  selected,
  hovered,
  onHover,
  onToggle,
  onOpen,
  onRetry,
  onGenerate,
  onCancel,
  missingRefs,
  strippedShots,
  allStripped,
  ttsCount,
  liveElapsedMs
}: {
  card: SegmentCard
  selected: boolean
  hovered: boolean
  onHover: (no: number | null) => void
  onToggle: () => void
  onOpen: () => void
  onRetry: () => void
  onGenerate: () => void
  onCancel: () => void
  missingRefs: boolean
  strippedShots: number
  allStripped: boolean
  ttsCount: number
  liveElapsedMs: number | null
}): React.JSX.Element {
  const { src, ref } = useFirstFrame(card.file)
  const hint = cardHint(card, liveElapsedMs)
  return (
    <div
      className={selected ? 'card sel' : 'card'}
      onClick={onOpen}
      onMouseEnter={() => onHover(card.no)}
      onMouseLeave={() => onHover(null)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen()
      }}
    >
      <div className="thumb-16x9" ref={ref}>
        {hovered && card.file ? (
          <video src={mediaUrl(card.file)} muted autoPlay loop playsInline />
        ) : src ? (
          <img src={src} alt={`段 ${card.no} 首帧`} loading="lazy" />
        ) : null}
        <span className="seg-no">段 {String(card.no).padStart(2, '0')}</span>
        <button
          type="button"
          className="check"
          aria-label={selected ? '取消选择' : '选择该段'}
          aria-pressed={selected}
          onClick={(e) => {
            e.stopPropagation()
            onToggle()
          }}
        >
          {selected ? '✓' : ''}
        </button>
        <span className={`badge ${STATE_BADGE[card.state]}`}>{STATE_LABEL[card.state]}</span>
        <span className="dur">{fmtDur(card.durSec)}</span>
        {!hovered && !src ? (
          <span className="ph-play" aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 10 10" focusable="false">
              <path d="M3 1.8 8 5l-5 3.2z" fill="currentColor" />
            </svg>
          </span>
        ) : null}
      </div>
      {card.state === 'running' ? (
        <div className="progress thin">
          <div className="progress-fill" style={{ width: '62%' }} />
        </div>
      ) : null}
      {strippedShots > 0 ? (
        <div className={allStripped ? 'card-board all' : 'card-board'} data-card-stripped={strippedShots}>
          本段剥离 {strippedShots} 镜（单独生成）{allStripped ? ' · 整段已不可再生成' : ''}
        </div>
      ) : null}
      {ttsCount > 0 ? (
        <div className="card-board" style={{ color: '#b45309' }}>
          纯画面出片 · 需后期 TTS 配音 {ttsCount} 句（点开复制文案）
        </div>
      ) : null}
      <div className="card-foot">
        <span className="dot" style={{ background: stateDot(card.state) }} />
        <span className="v">{card.version ? `V${card.version}` : '—'}</span>
        <span className="err" title={hint}>
          {card.state === 'failed' || card.state === 'cancelled' ? hint : missingRefs ? '缺参考图' : hint}
        </span>
        {card.state === 'running' ? (
          <button
            type="button"
            className="btn btn-ghost retry"
            onClick={(e) => {
              e.stopPropagation()
              onCancel()
            }}
          >
            中断
          </button>
        ) : (card.state === 'failed' || card.state === 'cancelled') && card.taskId ? (
          <button
            type="button"
            className="btn btn-ghost retry"
            onClick={(e) => {
              e.stopPropagation()
              onRetry()
            }}
          >
            重试
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-ghost retry"
            onClick={(e) => {
              e.stopPropagation()
              onGenerate()
            }}
          >
            {card.taskId ? '重跑' : '生成'}
          </button>
        )}
      </div>
    </div>
  )
}
