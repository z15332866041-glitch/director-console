import { useEffect, useMemo, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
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

function fmtDur(sec: number): string {
  if (!sec || !Number.isFinite(sec)) return '—'
  return `${sec.toFixed(2)}s`
}

export function GeneratePage({ project }: { project: Project | null }): React.JSX.Element {
  const [segments, setSegments] = useState<SegmentLike[]>([])
  const [tasks, setTasks] = useState<GenTaskLike[]>([])
  const [approvals, setApprovals] = useState<ApprovalLike[]>([])
  const [prompts, setPrompts] = useState<Record<number, string>>({})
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

  const [drawerRefs, setDrawerRefs] = useState<RefItem[]>([])
  const [drawerVersions, setDrawerVersions] = useState<VersionItem[]>([])
  const [drawerLoading, setDrawerLoading] = useState(false)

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
    const p = projectPath
    const activeProfile = profileOverride ?? profileId
    const [sb, gen, appr, pr, wf, dash, cs, b, a] = await Promise.all([
      window.dc.storyboard.get({ projectPath: p, ...epScope }),
      window.dc.generation.list({ projectPath: p, ...epScope }),
      window.dc.approval.list({ projectPath: p, ...epScope }),
      window.dc.prompt.list({ projectPath: p, ...epScope }),
      window.dc.workflow.list({ projectPath: p }),
      window.dc.cost.dashboard({ projectPath: p, topN: 5 }),
      window.dc.cost.summary({ projectPath: p }),
      window.dc.batch.list({ projectPath: p }),
      window.dc.audit.list({ projectPath: p, limit: 50 })
    ])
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
      ).then((entries) => setRefsCount(Object.fromEntries(entries)))
    }
    // generation.list 实际返回带 errorMessage 的任务行，共享声明里只列了 errorCode
    if (gen.ok) setTasks(gen.data as unknown as GenTaskLike[])
    if (appr.ok) setApprovals(appr.data as unknown as ApprovalLike[])
    if (pr.ok) setPrompts(Object.fromEntries(pr.data.map((x) => [x.no, x.text])))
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

  useEffect(() => {
    void load()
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

  const generateOne = async (card: SegmentCard): Promise<void> => {
    const text = prompts[card.no]
    if (!text) {
      toast.warn('该段还没有提示词，先到「提示词」页渲染')
      return
    }
    // 已经有成片时是「重跑」：先收反馈；参考图缺失只在首次生成时提醒
    if (card.taskId) {
      openRerunDialog(card)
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
    await rerunOne(card)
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
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const approveOne = async (card: SegmentCard): Promise<void> => {
    const r = await window.dc.approval.submit({ projectPath, ...epScope, segmentNo: card.no, verdict: 'pass' })
    if (r.ok) {
      toast.ok(`第 ${card.no} 段已通过`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const rerunOne = async (card: SegmentCard): Promise<void> => {
    if (card.taskId) {
      const r = await window.dc.generation.rerun({ projectPath, id: card.taskId })
      if (r.ok) {
        toast.ok(`已创建第 ${card.no} 段 v${r.data.version}`)
        void load()
      } else toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    const text = prompts[card.no]
    if (!text) {
      toast.warn('该段还没有提示词，先到「提示词」页渲染')
      return
    }
    const r = await window.dc.generation.start({
      projectPath,
      ...epScope,
      segmentNo: card.no,
      prompt: text,
      ...(profileId ? { profileId } : {})
    })
    if (r.ok) {
      toast.ok(`第 ${card.no} 段已加入队列`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const retryOne = async (card: SegmentCard): Promise<void> => {
    if (!card.taskId) return
    const r = await window.dc.generation.retry({ projectPath, id: card.taskId })
    if (r.ok) {
      toast.ok(`第 ${card.no} 段已重新入队`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const cancelOne = async (card: SegmentCard): Promise<void> => {
    if (!card.taskId) return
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

  const runQueue = async (): Promise<void> => {
    setBusy(true)
    const r = await window.dc.generation.run({ projectPath, ...epScope })
    setBusy(false)
    if (r.ok) {
      toast.ok(`队列执行：${r.data.processed} 个，失败 ${r.data.failed}${r.data.cancelled ? `，中断 ${r.data.cancelled}` : ''}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const openFile = async (file: string): Promise<void> => {
    const r = await window.dc.generation.openPath({ projectPath, relPath: file })
    if (!r.ok) toast.error(`${r.error.code}: ${r.error.message}`)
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

  return (
    <>
      <section className="panel">
        <div className="wall-head">
          <Select
            value={profileId}
            onChange={(e) => {
              const next = e.target.value
              setProfileId(next)
              localStorage.setItem(PROFILE_KEY, next)
              void load(next)
            }}
            style={{ minWidth: 200 }}
            aria-label="工作流档案"
          >
            {profiles.length === 0 ? <option value="">（还没有工作流档案）</option> : null}
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}（图 {p.summary.image} / 音 {p.summary.audio}）
              </option>
            ))}
          </Select>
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
          <Button type="button" variant="primary" onClick={() => void createBatchFromSelection()} disabled={busy}>
            建批次生成
          </Button>
          <span className="wall-summary">
            共 {stats.total} 段 · 当前筛选 {filtered.length} 段
          </span>
        </div>

        {selected.size > 0 ? (
          <div className="batchbar">
            已选 <b>{selected.size}</b> 段
            <Button type="button" variant="ghost" onClick={() => void batchRerun()} disabled={busy}>
              批量重跑
            </Button>
            <Button type="button" variant="ghost" onClick={() => void batchApprove()} disabled={busy}>
              批量审批
            </Button>
            <Button type="button" variant="ghost" onClick={toggleAllVisible}>
              全选本页
            </Button>
            <Button type="button" variant="ghost" onClick={() => setSelected(new Set())}>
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
                  missingRefs={(refsCount[card.no] ?? 0) === 0}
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
              <Button type="button" onClick={() => openRerunDialog(openCard)}>
                重跑
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => openCard.file && void openFile(openCard.file)}
                disabled={!openCard.file}
              >
                打开视频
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

      <RerunFeedbackDialog
        open={rerunTarget !== null}
        target={rerunTarget}
        projectPath={projectPath}
        {...(episodeId ? { episodeId } : {})}
        onClose={() => setRerunTarget(null)}
        onConfirmed={onRerunConfirmed}
      />

      <details className="panel" style={{ marginTop: 12 }}>
        <summary>工作流档案与导入（{profiles.length}）</summary>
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

      <details className="panel" style={{ marginTop: 12 }}>
        <summary>批次与成本</summary>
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

      <details className="panel" style={{ marginTop: 12 }}>
        <summary>质检与审计</summary>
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
  missingRefs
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
}): React.JSX.Element {
  const { src, ref } = useFirstFrame(card.file)
  const hint = cardHint(card)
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
