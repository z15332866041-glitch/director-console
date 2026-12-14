import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '@dc/contracts'
import { PROMPT_LEVELS, PROMPT_LEVEL_LABELS, SEGMENT_GENRE_LABELS } from '@dc/contracts'
import type { PromptLevel, SegmentGenre } from '@dc/contracts'
import { Button, Select, Tag } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { confirmDialog, toast } from '../ui/feedback'
import { Pager } from '../ui/wallUi'
import { pageSlice } from '../ui/wall'
import { RefGrid, trackStyle } from '../ui/visual'
import { invalidateSegmentRef, useSegmentRefs } from '../ui/segmentRefs'
import { modeText } from './refOverride'
import type { RefOverrideItem } from './refOverride'
import { RefOverrideDialog } from './RefOverrideDialog'
import { StoryboardFrameDialog } from './StoryboardFrameDialog'
import type { StoryboardFrameShot } from './StoryboardFrameDialog'
import type { AssetLike } from './assetsWall'
import { lineDiff, previousRev, diffStats } from './promptDiff'
import type { DiffRow } from './promptDiff'
import { forgetRev, knownRevs, recallRev, rememberRev } from './promptRevs'
import { colorVar, rulerTicks, segmentSeconds, speakerTone, trackLayout } from './visualTimeline'
import type { SegmentLike, TrackBlock } from './visualTimeline'
import { RerunFeedbackDialog, shotRefsOf } from './RerunFeedbackDialog'
import type { RerunTarget } from './RerunFeedbackDialog'
import { useEpisode } from './EpisodeContext'
import { forcedRenderScope, renderScopeAllowed } from './selfLearnWall'

interface Style {
  id: string
  displayName: string
  version: string
  model?: string
}

interface TtsLine {
  shotNo: number
  startSec: number
  endSec: number
  kind: 'vo' | 'inner'
  speaker: string
  text: string
}

interface Segment {
  no: number
  text: string
  rev: number
  styleId: string | null
  edited: boolean
  promptLevel: PromptLevel | null
  effectiveLevel: PromptLevel
  projectLevel: PromptLevel
  genre: SegmentGenre
  revs?: number[]
  ttsLines?: TtsLine[]
}

function formatSegmentTtsCopy(segNo: number, lines: readonly TtsLine[]): string {
  const head = `【第 ${String(segNo).padStart(2, '0')} 段 · 后期 TTS 配音文案】`
  const body = lines.map((l) => {
    const label = l.kind === 'vo' ? '旁白' : `心声·${l.speaker}`
    return `[镜${l.shotNo} ${l.startSec}–${l.endSec}s · ${label}] ${l.text}`
  })
  return [head, ...body].join('\n')
}

interface VoiceClip {
  character: string
  durationSec: number
}

interface Track {
  total: number
  blocks: TrackBlock[]
}

interface DiffState {
  fromRev: number
  toRev: number
  rows: DiffRow[]
}

const PAGE_SIZES = [6, 9, 12]

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    /* 退回 execCommand */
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

function toastWarnings(warnings: string[] | undefined, limit = 3): void {
  for (const warning of (warnings ?? []).slice(0, limit)) toast.warn(warning)
}

export function PromptPage({ project }: { project: Project | null }): React.JSX.Element {
  const [styles, setStyles] = useState<Style[]>([])
  const [styleId, setStyleId] = useState('minimax-h3')
  const [segments, setSegments] = useState<Segment[]>([])
  const [tracks, setTracks] = useState<Record<number, Track>>({})
  const [charOrder, setCharOrder] = useState<Record<string, number>>({})
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  /** 生成范围：全部 / 当前页 / 指定段；默认不自动生成，必须手动点 */
  const [renderScope, setRenderScope] = useState<'all' | 'page' | 'segment'>('segment')
  const [scopeNo, setScopeNo] = useState('')
  /** 档位/文戏武戏/模板改过但还没点「生成」：只提示，不自动重渲染。 */
  const [pendingRender, setPendingRender] = useState(false)
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(6)
  const [selectedRev, setSelectedRev] = useState<Record<number, number>>({})
  const [diffOn, setDiffOn] = useState<Record<number, boolean>>({})
  const [diffs, setDiffs] = useState<Record<number, DiffState>>({})
  const [editing, setEditing] = useState<Record<number, boolean>>({})
  const [instr, setInstr] = useState<Record<number, string>>({})
  const [issues, setIssues] = useState<{ level: string; code: string; message: string }[] | null>(null)
  const [rerunTarget, setRerunTarget] = useState<RerunTarget | null>(null)
  const [assetLib, setAssetLib] = useState<AssetLike[]>([])
  const [refRevision, setRefRevision] = useState(0)
  const [refDialogNo, setRefDialogNo] = useState<number | null>(null)
  const [refSaving, setRefSaving] = useState(false)
  const [boardShot, setBoardShot] = useState<StoryboardFrameShot | null>(null)
  const [selfLearn, setSelfLearn] = useState<{ enabled: boolean; lessons: string[] }>({ enabled: false, lessons: [] })
  const [selfLearnBusy, setSelfLearnBusy] = useState(false)
  const inFlight = useRef<Set<number>>(new Set())

  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const epScope = episodeId ? { episodeId } : {}
  const filtered = useMemo(() => {
    const q = query.trim()
    if (!q) return segments
    return segments.filter((s) => String(s.no).includes(q))
  }, [segments, query])
  const visible = useMemo(() => pageSlice(filtered, page, size), [filtered, page, size])
  const savedProfileId = localStorage.getItem('dc.workflowProfileId') ?? undefined
  const refState = useSegmentRefs(
    projectPath,
    visible.map((s) => s.no),
    savedProfileId,
    episodeId,
    refRevision
  )
  const [voices, setVoices] = useState<Record<number, VoiceClip[]>>({})
  // 参考图格数跟随当前工作流档案能力（GeneratePage 会把选中的档案 id 记在 localStorage）
  const [maxRefs, setMaxRefs] = useState(9)

  const reqIdRef = useRef(0)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const reqId = ++reqIdRef.current
    const [pr, sb, sc, sl] = await Promise.all([
      window.dc.prompt.list({ projectPath, ...epScope }),
      window.dc.storyboard.get({ projectPath, ...epScope }),
      window.dc.script.get({ projectPath, ...epScope }),
      window.dc.selfLearn.getState({ projectPath })
    ])
    if (reqId !== reqIdRef.current) return
    if (sl.ok) setSelfLearn(sl.data)
    if (!pr.ok) {
      toast.error(`${pr.error.code}: ${pr.error.message}`)
      return
    }
    const segs = pr.data as unknown as Segment[]
    setSegments(segs)
    setDiffs({})
    inFlight.current.clear()
    for (const s of segs) if (s.rev >= 1) rememberRev(projectPath, s.no, s.rev, s.text)
    const map: Record<number, Track> = {}
    if (sb.ok) {
      for (const seg of sb.data.segments as unknown as SegmentLike[]) {
        const total = segmentSeconds(seg)
        map[seg.no] = { total, blocks: trackLayout(seg.shots, total) }
      }
    }
    setTracks(map)
    // 说话人颜色跟剧本页角色顺序对齐，同一角色跳页不变色
    if (sc.ok && sc.data) {
      const doc = sc.data as {
        structured?: {
          extraction?: {
            paceMode?: 'drama' | 'infoflow'
            characters?: { name: string; aliases?: string[] }[]
          }
        } | null
      }
      const order: Record<string, number> = {}
      ;(doc.structured?.extraction?.characters ?? []).forEach((c, i) => {
        order[c.name] = i
        for (const a of c.aliases ?? []) order[a] = i
      })
      setCharOrder(order)
      if (doc.structured?.extraction?.paceMode === 'infoflow' && segs.every((s) => !s.styleId)) {
        setStyleId((cur) => (cur === 'minimax-h3' ? 'minimax-h3-infoflow' : cur))
      }
    } else {
      setCharOrder({})
    }
  }

  useEffect(() => {
    void window.dc.prompt.styles().then((r) => {
      if (r.ok) {
        setStyles(r.data)
        if (r.data[0]) setStyleId((cur) => (cur && r.data.some((s) => s.id === cur) ? cur : r.data[0]!.id))
      }
    })
  }, [])

  useEffect(() => {
    void load()
    return () => {
      reqIdRef.current++
    }
  }, [projectPath, episodeId])

  // 自学习开启时生成范围强制锁「指定段」，关闭后不强行改回用户选择
  useEffect(() => {
    setRenderScope((cur) => forcedRenderScope(selfLearn.enabled, cur))
  }, [selfLearn.enabled])

  const toggleSelfLearn = async (): Promise<void> => {
    if (!projectPath) return
    const next = !selfLearn.enabled
    setSelfLearnBusy(true)
    const r = await window.dc.selfLearn.setEnabled({ projectPath, enabled: next })
    setSelfLearnBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    setSelfLearn(r.data)
    if (next) {
      setRenderScope('segment')
      toast.ok('自学习优化已开启：只支持逐段生成，每段出片后 AI 看片复盘')
    } else {
      toast.ok('自学习优化已关闭：不再自动看片，已积累的优化经验保留')
    }
  }

  // 切集：分页/编辑/版本选择都属于上一集，清掉避免串到新集同号段
  useEffect(() => {
    setPage(1)
    setEditing({})
    setSelectedRev({})
    setIssues(null)
    setRerunTarget(null)
  }, [episodeId])

  useEffect(() => {
    if (!projectPath) return
    let alive = true
    void window.dc.workflow.list({ projectPath }).then((r) => {
      if (!alive || !r.ok) return
      const saved = localStorage.getItem('dc.workflowProfileId')
      const chosen = r.data.find((p) => p.id === saved) ?? r.data[0]
      setMaxRefs(Math.max(0, chosen?.capability?.maxImages ?? 9))
    })
    return () => {
      alive = false
    }
  }, [projectPath])

  // 手动参考图弹窗用的资产库（人物/场景/道具，含阶段图）
  useEffect(() => {
    if (!projectPath) return
    let alive = true
    void window.dc.asset.list({ projectPath }).then((r) => {
      if (alive && r.ok) setAssetLib(r.data as unknown as AssetLike[])
    })
    return () => {
      alive = false
    }
  }, [projectPath])

  /** 打开单镜头分镜图弹窗：只带镜头定位信息，具体状态由弹窗自己拉。 */
  const openBoardDialog = (segNo: number, block: TrackBlock): void => {
    if (!block.id) {
      toast.warn('该镜头缺少 id（分镜数据过旧），请到分镜页重新保存一次')
      return
    }
    setBoardShot({
      shotId: block.id,
      segmentNo: segNo,
      shotNo: block.no,
      size: block.size || null,
      durSec: block.durSec
    })
  }

  const openRefDialog = (no: number): void => {
    setRefDialogNo(no)
    if (projectPath) {
      void window.dc.asset.list({ projectPath }).then((r) => {
        if (r.ok) setAssetLib(r.data as unknown as AssetLike[])
      })
    }
  }

  /** 保存手动列表：完全覆盖该段自动解析，随后只刷新这一段。 */
  const saveRefOverride = async (no: number, refs: RefOverrideItem[]): Promise<void> => {
    setRefSaving(true)
    const r = await window.dc.segment.setRefOverride({ projectPath, ...epScope, segmentNo: no, refs })
    setRefSaving(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    invalidateSegmentRef(projectPath, episodeId, savedProfileId, no)
    setRefRevision((value) => value + 1)
    setRefDialogNo(null)
    toast.ok(`第 ${no} 段已追加 ${r.data.refs.length} 张手动参考图（自动结果保留）`)
  }

  /** 恢复自动：清空覆盖，回到 场景 → 角色 → 道具。 */
  const clearRefOverride = async (no: number): Promise<void> => {
    const r = await window.dc.segment.clearRefOverride({ projectPath, ...epScope, segmentNo: no })
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    invalidateSegmentRef(projectPath, episodeId, savedProfileId, no)
    setRefRevision((value) => value + 1)
    toast.ok(`第 ${no} 段已恢复自动参考图`)
  }

  // 音色只读展示：跟生成链路一样调用 voice.allocateSegment，本页不改分配
  useEffect(() => {
    if (!projectPath || visible.length === 0) return
    let alive = true
    const savedProfile = localStorage.getItem('dc.workflowProfileId')
    void Promise.all(
      visible.map(async (s) => {
        const r = await window.dc.voice.allocate({
          projectPath,
          segmentNo: s.no,
          ...epScope,
          ...(savedProfile ? { profileId: savedProfile } : {})
        })
        const clips = r.ok ? r.data.clips.map((c) => ({ character: c.character, durationSec: c.durationSec })) : []
        return [s.no, clips] as const
      })
    ).then((pairs) => {
      if (!alive) return
      const next: Record<number, VoiceClip[]> = {}
      for (const [no, clips] of pairs) next[no] = clips
      setVoices(next)
    })
    return () => {
      alive = false
    }
  }, [projectPath, visible, episodeId])

  useEffect(() => {
    setPage(1)
  }, [query])

  // 只给当前页里 rev≥2 的段补一次「上一版正文」：服务端 diff 反推旧版，写进本地版本缓存。
  useEffect(() => {
    if (!projectPath || visible.length === 0) return
    let alive = true
    for (const seg of visible) {
      if (seg.rev < 2 || diffs[seg.no] || inFlight.current.has(seg.no)) continue
      inFlight.current.add(seg.no)
      void window.dc.prompt.diff({ projectPath, ...epScope, no: seg.no }).then((r) => {
        inFlight.current.delete(seg.no)
        if (!r.ok) return
        const { fromRev, toRev, lines } = r.data
        const before = lines
          .filter((l) => l.type !== 'add')
          .map((l) => l.text)
          .join('\n')
        rememberRev(projectPath, seg.no, fromRev, before)
        if (!alive) return
        setDiffs((prev) => ({
          ...prev,
          [seg.no]: { fromRev, toRev, rows: lines.map((l) => ({ kind: l.type, text: l.text })) }
        }))
      })
    }
    return () => {
      alive = false
    }
  }, [projectPath, visible, diffs, episodeId])

  /** 按选择的参数与范围生成提示词；不会在抽取/进页面时自动跑。 */
  const render = async (): Promise<void> => {
    if (!project) return
    if (!renderScopeAllowed(selfLearn.enabled, renderScope)) {
      setRenderScope('segment')
      toast.warn('自学习优化开启时只支持逐段生成，已锁定为「指定段」')
      return
    }
    if (renderScope === 'segment') {
      const no = Number(scopeNo)
      if (!Number.isInteger(no) || no <= 0) {
        toast.warn('先填要生成的段号')
        return
      }
      setBusy(true)
      const r = await window.dc.prompt.render({ projectPath: project.path, ...epScope, styleId, no })
      setBusy(false)
      if (r.ok) {
        setPendingRender(false)
        toast.ok(`已生成第 ${no} 段`)
        toastWarnings(r.data.warnings)
        void load()
      } else toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    if (renderScope === 'page') {
      const nos = visible.map((s) => s.no)
      if (nos.length === 0) return
      setBusy(true)
      let done = 0
      const warnings: string[] = []
      for (const no of nos) {
        const r = await window.dc.prompt.render({ projectPath: project.path, ...epScope, styleId, no })
        if (r.ok) {
          done++
          warnings.push(...r.data.warnings)
        } else {
          toast.error(`第 ${no} 段失败：${r.error.message}`)
          break
        }
      }
      setBusy(false)
      if (done > 0) {
        setPendingRender(false)
        toast.ok(`已生成本页 ${done} 段`)
        if (warnings.length) toastWarnings([...new Set(warnings)])
        void load()
      }
      return
    }
    const ok = await confirmDialog(
      '生成全部段提示词',
      `将按当前档位、模板重写 ${segments.length} 段，覆盖手改（旧版本保留）。确定继续？`
    )
    if (!ok) return
    setBusy(true)
    const r = await window.dc.prompt.render({ projectPath: project.path, ...epScope, styleId })
    setBusy(false)
    if (r.ok) {
      setPendingRender(false)
      toast.ok(`已生成 ${r.data.segments.length} 段（旧版本保留在 rev 历史）`)
      toastWarnings(r.data.warnings)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const save = async (seg: Segment): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.prompt.save({ projectPath: project.path, ...epScope, no: seg.no, text: seg.text })
    setBusy(false)
    if (r.ok) {
      rememberRev(project.path, seg.no, r.data.rev, r.data.text)
      setEditing((prev) => ({ ...prev, [seg.no]: false }))
      setSelectedRev((prev) => ({ ...prev, [seg.no]: r.data.rev }))
      setDiffs((prev) => {
        const next = { ...prev }
        delete next[seg.no]
        return next
      })
      toast.ok(`第 ${seg.no} 段已保存 rev${r.data.rev}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 删除某一个历史版本：不能删当前版、不能删到 0 版；删完本地版本 md 一并清理。 */
  const removeRev = async (seg: Segment, rev: number): Promise<void> => {
    const ok = await confirmDialog(
      `删除第 ${seg.no} 段 V${rev}？`,
      `将删除 V${rev} 的正文与本地版本文件，且不可恢复；当前版本 V${seg.rev} 不能删除。`
    )
    if (!ok) return
    setBusy(true)
    const r = await window.dc.prompt.deleteRev({ projectPath, ...epScope, no: seg.no, rev })
    setBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    forgetRev(projectPath, seg.no, rev)
    setSelectedRev((prev) => ({ ...prev, [seg.no]: r.data.rev }))
    setEditing((prev) => ({ ...prev, [seg.no]: false }))
    setDiffs((prev) => {
      const next = { ...prev }
      delete next[seg.no]
      return next
    })
    toast.ok(`第 ${seg.no} 段已删除 V${rev}，剩余 ${r.data.revs.length} 版`)
    void load()
  }

  const exportDraft = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.prompt.exportDraft({ projectPath: project.path, ...epScope })
    if (r.ok) toast.ok(`草稿已导出：${r.data.segments} 段 → 提示词/草稿.md`)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const consistency = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.prompt.consistency({ projectPath: project.path, ...epScope })
    if (r.ok) {
      setIssues(r.data.issues)
      toast.ok(`一致性检查：${r.data.errors} error / ${r.data.warnings} warning`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const rewrite = async (no: number): Promise<void> => {
    if (!project) return
    const instruction = (instr[no] ?? '').trim()
    if (!instruction) {
      toast.warn('先填写改写指令')
      return
    }
    setBusy(true)
    const r = await window.dc.prompt.chatEdit({ projectPath: project.path, ...epScope, no, instruction })
    setBusy(false)
    if (r.ok) {
      rememberRev(project.path, no, r.data.rev, r.data.text)
      setSelectedRev((prev) => ({ ...prev, [no]: r.data.rev }))
      setDiffs((prev) => {
        const next = { ...prev }
        delete next[no]
        return next
      })
      toast.ok(`第 ${no} 段已改写 rev${r.data.rev}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const patch = (no: number, text: string): void => {
    setSegments(segments.map((s) => (s.no === no ? { ...s, text } : s)))
  }

  const projectLevel: PromptLevel = segments[0]?.projectLevel ?? 'simple'
  // 弹窗初值：手动列表（缓存里的稳定引用），避免每次渲染都重置选择
  const dialogValue = useMemo<RefOverrideItem[]>(
    () => (refDialogNo !== null ? (refState[refDialogNo]?.override ?? []) : []),
    [refDialogNo, refState]
  )

  /** 项目默认档位：保存后整片重渲染，规则立即生效。 */
  const changeProjectLevel = async (level: PromptLevel): Promise<void> => {
    setBusy(true)
    const saved = await window.dc.prompt.setLevel({ projectPath, ...epScope, level })
    if (!saved.ok) {
      setBusy(false)
      toast.error(`${saved.error.code}: ${saved.error.message}`)
      return
    }
    setBusy(false)
    // 改档位只落库，不自动重渲染：什么时候重写提示词由用户点「生成」决定
    setPendingRender(true)
    setSelectedRev({})
    toast.ok(`项目默认档位已改为「${PROMPT_LEVEL_LABELS[level]}」，点「生成」后按新档位重写提示词`)
    void load()
  }

  /** 段级档位：保存后只重渲染该段。 */
  const changeSegmentLevel = async (seg: Segment, level: PromptLevel | null): Promise<void> => {
    setBusy(true)
    const saved = await window.dc.prompt.setLevel({ projectPath, ...epScope, no: seg.no, level })
    if (!saved.ok) {
      setBusy(false)
      toast.error(`${saved.error.code}: ${saved.error.message}`)
      return
    }
    setBusy(false)
    // 只改档位，不重渲染（重写提示词要用户点「生成」）
    setPendingRender(true)
    toast.ok(
      `第 ${seg.no} 段档位已存为：${level ? PROMPT_LEVEL_LABELS[level] : `跟随项目默认（${PROMPT_LEVEL_LABELS[saved.data.projectLevel]}）`}，点「生成」后按新档位重写`
    )
    void load()
  }

  /** 文戏/武戏：保存后重渲染该段，武戏规则才进提示词。 */
  const changeGenre = async (seg: Segment, genre: SegmentGenre): Promise<void> => {
    setBusy(true)
    const saved = await window.dc.prompt.setGenre({ projectPath, ...epScope, no: seg.no, genre })
    if (!saved.ok) {
      setBusy(false)
      toast.error(`${saved.error.code}: ${saved.error.message}`)
      return
    }
    setBusy(false)
    // 只改类型，不重渲染：武戏规则等用户点「生成」时再写进提示词
    setPendingRender(true)
    toast.ok(`第 ${seg.no} 段已标记为${SEGMENT_GENRE_LABELS[genre]}，点「生成」后按新类型重写`)
    void load()
  }

  const openRerun = (seg: Segment): void => {
    if (!seg.text.trim()) {
      toast.warn('该段还没有提示词，先重渲染一次')
      return
    }
    const blocks = tracks[seg.no]?.blocks ?? []
    setRerunTarget({
      segmentNo: seg.no,
      shots: shotRefsOf(blocks.map((b) => ({ no: b.no, durSec: b.durSec })))
    })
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
    const seg = segments.find((s) => s.no === target.segmentNo)
    if (!seg) return

    if (input.mode === 'ai') {
      toast.ok(`第 ${seg.no} 段已保存 AI 修改稿，可直接编辑或到生成页重跑`)
      void load()
      return
    }

    // 直接重抽：按当前档位/类型重渲染本段，再用新旧正文落一份真实反馈
    const before = seg.text
    setBusy(true)
    const r = await window.dc.prompt.render({ projectPath, ...epScope, styleId, no: seg.no })
    setBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    const after = r.data.segments[0]?.text ?? before
    const rec = await window.dc.prompt.recordRerun({
      projectPath,
      ...epScope,
      ...input.feedback,
      accepted: false,
      promptBefore: before || after,
      promptAfter: after
    })
    if (!rec.ok) toast.warn(`反馈未落库：${rec.error.message}`)
    toast.ok(`第 ${seg.no} 段已重渲染（提示词未改）`)
    void load()
  }

  const versionsOf = (seg: Segment): { rev: number; known: boolean }[] => {
    if (seg.rev < 1) return []
    const all = seg.revs?.length
      ? [...seg.revs].sort((a, b) => a - b)
      : Array.from({ length: seg.rev }, (_, index) => index + 1)
    const known = new Set(knownRevs(projectPath, seg.no))
    known.add(seg.rev)
    return all.slice(-9).map((rev) => ({ rev, known: known.has(rev) || rev === seg.rev }))
  }

  const selectedOf = (seg: Segment): number => {
    const cur = selectedRev[seg.no] ?? seg.rev
    if (cur < 1) return seg.rev
    return versionsOf(seg).some((version) => version.rev === cur) ? cur : seg.rev
  }

  const textOf = (seg: Segment, rev: number): string | null =>
    rev === seg.rev ? seg.text : recallRev(projectPath, seg.no, rev)

  const diffOf = (seg: Segment): { prev: number; cur: number; rows: DiffRow[] } | null => {
    const cur = selectedOf(seg)
    if (cur < 1) return null
    const revs = versionsOf(seg)
      .filter((v) => v.known)
      .map((v) => v.rev)
    const prev = previousRev(revs, cur)
    if (prev === null) return null
    const before = textOf(seg, prev)
    const after = textOf(seg, cur)
    if (before !== null && after !== null) return { prev, cur, rows: lineDiff(before, after) }
    const cached = diffs[seg.no]
    if (cached && cached.fromRev === prev && cached.toRev === cur) return { prev, cur, rows: cached.rows }
    return null
  }

  const totalTtsLines = useMemo(
    () => segments.reduce((sum, s) => sum + (s.ttsLines?.length ?? 0), 0),
    [segments]
  )

  const copyAllTts = async (): Promise<void> => {
    const blocks = segments
      .filter((s) => (s.ttsLines?.length ?? 0) > 0)
      .map((s) => formatSegmentTtsCopy(s.no, s.ttsLines!))
    if (blocks.length === 0) return
    const ok = await copyText(blocks.join('\n\n'))
    if (ok) toast.ok(`已复制本集全部 ${totalTtsLines} 条旁白/心声 TTS 文案`)
    else toast.error('复制失败')
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>提示词</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <div className="page-head">
        <div>
          <h2>提示词</h2>
          {selfLearn.enabled ? (
            <p className="subtitle num">自学习优化已开启 · 仅逐段 · 已确认经验 {selfLearn.lessons.length} 条</p>
          ) : null}
        </div>
        <div className="vis-actions">
          <label
            className="settings-switch selflearn-switch"
            title="默认关闭；开启后一次只能生成一段，出片后 AI 自动看片并给优化建议。随时可关，已确认经验保留。"
          >
            <input
              type="checkbox"
              checked={selfLearn.enabled}
              onChange={() => void toggleSelfLearn()}
              disabled={busy || selfLearnBusy}
              aria-label="自学习优化开关"
            />
            <span className="settings-switch-track">
              <span className="settings-switch-thumb" />
            </span>
            <span>自学习优化</span>
          </label>
          <span className="toolbar-divider" aria-hidden="true" />
          {totalTtsLines > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void copyAllTts()}
              disabled={busy}
              title="一键复制本集所有旁白/心声文案及时间点，直接粘贴进 TTS 工具配音"
            >
              复制旁白/心声文案（{totalTtsLines}）
            </Button>
          ) : null}
          <Button type="button" variant="ghost" size="sm" onClick={() => void consistency()} disabled={busy}>
            一致性检查
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => void exportDraft()} disabled={busy}>
            导出草稿
          </Button>
        </div>
      </div>

      <div className="prompt-cmd-bar toolbar-sticky">
        <div className="toolbar-group">
          <span className="muted small" style={{ paddingLeft: 4 }}>
            项目默认档位
          </span>
          <Select
            value={projectLevel}
            onChange={(e) => void changeProjectLevel(e.target.value as PromptLevel)}
            aria-label="项目默认提示词档位"
            disabled={busy}
          >
            {PROMPT_LEVELS.map((level) => (
              <option key={level} value={level}>
                {PROMPT_LEVEL_LABELS[level]}
              </option>
            ))}
          </Select>
          <Select
            value={styleId}
            onChange={(e) => {
              setStyleId(e.target.value)
              setPendingRender(true)
            }}
            aria-label="提示词模板"
          >
            {styles.map((s) => (
              <option key={s.id} value={s.id}>
                {s.displayName}（{s.version}）
              </option>
            ))}
          </Select>
        </div>
        <span className="toolbar-divider" aria-hidden="true" />
        <div className="toolbar-group">
          <Select
            value={renderScope}
            onChange={(e) => setRenderScope(e.target.value as typeof renderScope)}
            aria-label="生成范围"
            disabled={selfLearn.enabled}
          >
            <option value="segment">指定段</option>
            <option value="page" disabled={selfLearn.enabled}>
              当前页
            </option>
            <option value="all" disabled={selfLearn.enabled}>
              全部段
            </option>
          </Select>
          {renderScope === 'segment' ? (
            <input
              className="input num"
              style={{ width: 72 }}
              placeholder="段号"
              value={scopeNo}
              onChange={(e) => setScopeNo(e.target.value.replace(/\D/g, ''))}
              aria-label="段号"
            />
          ) : null}
          <Button type="button" variant="primary" onClick={() => void render()} disabled={busy}>
            {busy ? '生成中…' : renderScope === 'all' ? '生成全部' : renderScope === 'page' ? '生成本页' : '生成这一段'}
          </Button>
        </div>
        {pendingRender ? (
          <span className="prompt-cmd-status" role="status">
            <Tag tone="warn" dot>
              待重写
            </Tag>
            <span>设置已改，点上面的按钮后才会重写提示词</span>
          </span>
        ) : null}
      </div>

      <div className="vis-toolbar">
        <input
          className="input num"
          style={{ maxWidth: 200 }}
          placeholder="按段号筛选，如 12"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="按段号筛选"
        />
        <span className="muted num">
          共 {segments.length} 段 · 手改 {segments.filter((s) => s.edited).length} 段 · 当前页 {visible.length} 段
        </span>
        <span
          className="muted"
          style={{ marginLeft: 'auto', fontSize: 11.5 }}
          title={
            selfLearn.enabled
              ? '自学习已开启：范围锁定「指定段」，批量/全部入口禁用'
              : '生成范围可选指定段/当前页/全部；覆盖手改时旧版本保留在 rev 历史'
          }
        >
          {selfLearn.enabled ? '自学习已开启：仅逐段生成' : '覆盖手改时旧版保留在 rev 历史'}
        </span>
      </div>

      {selfLearn.lessons.length > 0 ? (
        <details className="panel details-panel selflearn-lessons">
          <summary>
            本项目已确认的优化经验
            <span className="details-count num">{selfLearn.lessons.length} 条</span>
          </summary>
          <div className="panel-inner">
            <p className="muted small">这些经验会在后续生成/改写提示词时自动作为 LLM 约束参考。</p>
            <ul className="issue-list">
              {selfLearn.lessons.map((lesson, index) => (
                <li key={`${index}-${lesson.slice(0, 12)}`}>{lesson}</li>
              ))}
            </ul>
          </div>
        </details>
      ) : null}

      {issues ? (
        <div className="panel-inner">
          <h3>一致性结果</h3>
          {issues.length === 0 ? (
            <p className="muted">没有发现问题。</p>
          ) : (
            <ul className="issue-list">
              {issues.map((it, i) => (
                <li key={i} className={`issue-${it.level}`}>
                  [{it.level}] {it.code} — {it.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {segments.length === 0 ? (
        <EmptyState title="还没有提示词" hint="先在分镜页生成分镜，再点“重新渲染全部段”。" />
      ) : filtered.length === 0 ? (
        <EmptyState title={`没有匹配「${query}」的段落`} hint="清空筛选可看到全部段落。" />
      ) : (
        <>
          <div className="vis-cards">
            {visible.map((s) => {
              const track = tracks[s.no]
              const total = track?.total || 15
              const rev = selectedOf(s)
              const vers = versionsOf(s)
              const curText = textOf(s, rev) ?? ''
              const isCurrent = rev === s.rev
              const refStateOf = refState[s.no]
              const refs = refStateOf?.refs ?? []
              const override = refStateOf?.override ?? []
              const shownRefs = refs.filter((r) => r.exists)
              const voiceClips = voices[s.no] ?? []
              const cmp = diffOn[s.no] ? diffOf(s) : null
              const cmpStats = cmp ? diffStats(cmp.rows) : null
              const unreviewed = s.rev < 1
              return (
                <article key={s.no} className="vis-pcard">
                  <div className="vis-phead">
                    <strong>第 {s.no} 段</strong>
                    <span className={unreviewed ? 'tag' : isCurrent ? 'tag tag-ok' : 'tag'}>
                      {unreviewed ? '未渲染' : isCurrent ? `当前 V${s.rev}` : `旧版 V${rev}`}
                    </span>
                    {s.edited ? <span className="tag tag-warn">手改</span> : <span className="tag">模板</span>}
                    {s.styleId ? <span className="muted small">{s.styleId}</span> : null}
                    <Select
                      className="mini-select"
                      value={s.promptLevel ?? 'default'}
                      aria-label={`第 ${s.no} 段提示词档位`}
                      disabled={busy}
                      onChange={(e) => {
                        const v = e.target.value
                        void changeSegmentLevel(s, v === 'default' ? null : (v as PromptLevel))
                      }}
                    >
                      <option value="default">档位：默认（{PROMPT_LEVEL_LABELS[s.projectLevel]}）</option>
                      {PROMPT_LEVELS.map((level) => (
                        <option key={level} value={level}>
                          档位：{PROMPT_LEVEL_LABELS[level]}
                        </option>
                      ))}
                    </Select>
                    <span className="chips" role="group" aria-label={`第 ${s.no} 段文戏武戏`}>
                      {(['drama', 'action'] as SegmentGenre[]).map((genre) => (
                        <button
                          key={genre}
                          type="button"
                          className={s.genre === genre ? 'chip on' : 'chip'}
                          aria-pressed={s.genre === genre}
                          disabled={busy}
                          onClick={() => {
                            if (s.genre !== genre) void changeGenre(s, genre)
                          }}
                        >
                          {SEGMENT_GENRE_LABELS[genre]}
                        </button>
                      ))}
                    </span>
                    <span className="spacer" />
                    <span className="vis-vchips" role="group" aria-label={`第 ${s.no} 段版本`}>
                      {vers.map((v) => (
                        <button
                          key={v.rev}
                          type="button"
                          className={['vis-vchip', rev === v.rev ? 'on' : '', v.known ? '' : 'off'].filter(Boolean).join(' ')}
                          title={v.known ? `查看 V${v.rev}` : '正文未缓存（提示词 IPC 只回传最近两版）'}
                          onClick={() => {
                            if (!v.known) {
                              toast.info(`V${v.rev} 正文不在本地缓存：提示词 IPC 只回传最近两版`)
                              return
                            }
                            setSelectedRev((prev) => ({ ...prev, [s.no]: v.rev }))
                            if (v.rev !== s.rev) setEditing((prev) => ({ ...prev, [s.no]: false }))
                          }}
                        >
                          V{v.rev}
                        </button>
                      ))}
                      {rev !== s.rev && vers.length > 1 ? (
                        <Button
                          type="button"
                          variant="danger"
                          data-prompt-delete-rev={rev}
                          disabled={busy}
                          title={`删除第 ${s.no} 段 V${rev}`}
                          onClick={() => void removeRev(s, rev)}
                        >
                          删除 V{rev}
                        </Button>
                      ) : null}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={!curText}
                      onClick={() => {
                        void copyText(isCurrent ? s.text : curText).then((ok) =>
                          ok ? toast.ok(`已复制第 ${s.no} 段 V${rev}`) : toast.error('复制失败')
                        )
                      }}
                    >
                      复制
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={!diffOf(s)}
                      onClick={() => {
                        setDiffOn((prev) => ({ ...prev, [s.no]: !prev[s.no] }))
                        setEditing((prev) => ({ ...prev, [s.no]: false }))
                      }}
                    >
                      {cmp ? '收起对比' : '对比上一版'}
                    </Button>
                  </div>

                  <div className="vis-bar" aria-hidden="true" title={`第 ${s.no} 段 15s 时间条`}>
                    {track && track.blocks.length > 0 ? (
                      track.blocks.map((b) => {
                        const tone = b.speaker ? (charOrder[b.speaker] ?? speakerTone(b.speaker)) : null
                        return (
                          <span
                            key={b.no}
                            className={b.boardEnabled ? 'vis-bar-seg has-board' : 'vis-bar-seg'}
                            style={{
                              ...trackStyle(b.leftPct, b.widthPct),
                              background: tone === null ? 'var(--muted)' : colorVar(tone)
                            }}
                            title={`镜头 ${b.no} · ${b.size || '未填景别'} · ${b.durSec}s${b.line ? ` · ${b.speaker ?? ''}：${b.line}` : ''}${
                              b.boardEnabled ? ' · 已开启分镜图（本镜单独生成）' : ''
                            }`}
                          >
                            {b.widthPct >= 12 ? `镜${b.no}` : ''}
                            <button
                              type="button"
                              className={b.boardEnabled ? 'vis-bar-board on' : 'vis-bar-board'}
                              data-shot-board={b.no}
                              aria-label={`镜头 ${b.no} 分镜图${b.boardEnabled ? '（已启用）' : ''}`}
                              title={b.boardEnabled ? '分镜图已启用，点击编辑' : '生成这镜的分镜图（单独生成）'}
                              onClick={(event) => {
                                event.stopPropagation()
                                openBoardDialog(s.no, b)
                              }}
                            >
                              {b.boardEnabled ? '分镜 ✓' : '分镜'}
                            </button>
                          </span>
                        )
                      })
                    ) : (
                      <span className="vis-bar-seg empty">本段没有分镜，先生成分镜再渲染提示词</span>
                    )}
                  </div>
                  <div className="vis-scale">
                    {rulerTicks(total).map((t) => (
                      <span key={t}>{Number.isInteger(t) ? t : t.toFixed(1)}s</span>
                    ))}
                  </div>

                  {(s.ttsLines?.length ?? 0) > 0 ? (
                    <div
                      className="callout callout-warn"
                      data-tts-callout={s.no}
                      style={{
                        margin: '10px 0 8px',
                        padding: '10px 12px',
                        borderRadius: 8,
                        background: 'rgba(245, 158, 11, 0.10)',
                        border: '1px solid rgba(245, 158, 11, 0.35)'
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6, flexWrap: 'wrap' }}>
                        <Tag tone="warn">后期 TTS 配音文案</Tag>
                        <span className="muted small">本段旁白/心声只生纯画面、不出人声，请用下方文案自行 TTS 配音</span>
                        <span className="spacer" />
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            const plain = s.ttsLines!.map((l) => l.text).join('\n')
                            void copyText(plain).then((ok) =>
                              ok ? toast.ok(`已复制第 ${s.no} 段纯文案（${s.ttsLines!.length} 句）`) : toast.error('复制失败')
                            )
                          }}
                        >
                          复制纯文案
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => {
                            void copyText(formatSegmentTtsCopy(s.no, s.ttsLines!)).then((ok) =>
                              ok ? toast.ok(`已复制第 ${s.no} 段带时间码文案`) : toast.error('复制失败')
                            )
                          }}
                        >
                          复制含时间码
                        </Button>
                      </div>
                      <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
                        {s.ttsLines!.map((item, idx) => (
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

                  <div className="vis-pbody">
                    <div className="vis-ptext">
                      {cmp ? (
                        <div className="vis-diff">
                          <div className="vis-diff-legend" style={{ padding: '6px 8px' }}>
                            <span>
                              V{cmp.prev} → V{cmp.cur}
                            </span>
                            <b className="add">新增 {cmpStats?.add ?? 0}</b>
                            <b className="del">删除 {cmpStats?.del ?? 0}</b>
                            <b className="mod">修改 {cmpStats?.mod ?? 0}</b>
                          </div>
                          {cmp.rows.map((r, i) => (
                            <div key={i} className={`drow ${r.kind === 'same' ? '' : r.kind}`}>
                              <span className="ln">
                                {r.kind === 'add' ? '+' : r.kind === 'del' ? '−' : r.kind === 'mod' ? '~' : ''}
                              </span>
                              <span className="tx">
                                {r.kind === 'mod' ? (
                                  <>
                                    <span className="of">{r.oldText}</span>
                                    <span>{r.text}</span>
                                  </>
                                ) : (
                                  r.text
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : editing[s.no] && isCurrent ? (
                        <textarea
                          className="prompt-editor"
                          data-prompt-editor={s.no}
                          aria-label={`第 ${s.no} 段正文`}
                          value={s.text}
                          onChange={(e) => patch(s.no, e.target.value)}
                          rows={14}
                          autoFocus
                          spellCheck={false}
                        />
                      ) : curText ? (
                        <pre>{curText}</pre>
                      ) : (
                        <p className="vis-empty" style={{ padding: '12px' }}>
                          {unreviewed
                            ? '还没有提示词 — 先在上面选好档位/模板与范围，再点「生成」。'
                            : '该版本正文不在本地缓存；点「对比上一版」可看最近两版差异。'}
                        </p>
                      )}
                    </div>

                    <aside className="vis-prefs">
                      <div className="section-title">
                        参考图 {shownRefs.length}/{Math.max(maxRefs, shownRefs.length)}
                      </div>
                      <div className="ref-mode" data-ref-mode={override.length > 0 ? 'manual' : 'auto'}>
                        <span className={override.length > 0 ? 'tag tag-ok' : 'tag'}>{modeText(override)}</span>
                        <Button type="button" variant="ghost" data-ref-open onClick={() => openRefDialog(s.no)}>
                          手动参考图
                        </Button>
                        {override.length > 0 ? (
                          <Button type="button" variant="ghost" data-ref-reset onClick={() => void clearRefOverride(s.no)}>
                            恢复自动
                          </Button>
                        ) : null}
                      </div>
                      <RefGrid refs={refs} limit={Math.max(maxRefs, shownRefs.length)} />
                      <p className="vis-voice">
                        {voiceClips.length ? (
                          <>音色：{voiceClips.map((c) => `${c.character} ${Math.round(c.durationSec)}s`).join('、')}</>
                        ) : (s.ttsLines?.length ?? 0) > 0 ? (
                          <span className="none">音色：纯画面（旁白/心声后期 TTS）</span>
                        ) : (
                          <span className="none">音色：无</span>
                        )}
                      </p>
                      {refs.length === 0 ? (
                        <p className="vis-note">本段还没有可用参考图</p>
                      ) : shownRefs.length < refs.length ? (
                        <p className="vis-note">其中 {refs.length - shownRefs.length} 张文件缺失。</p>
                      ) : null}
                    </aside>
                  </div>

                  <div className="vis-foot">
                    {isCurrent ? (
                      <>
                        <Button
                          type="button"
                          variant="ghost"
                          data-prompt-edit-toggle={s.no}
                          onClick={() => {
                            const next = !editing[s.no]
                            setEditing((prev) => ({ ...prev, [s.no]: next }))
                            // 「对比上一版」优先于编辑；进入编辑必须先收起 diff，否则原地看不到 textarea
                            if (next) setDiffOn((prev) => ({ ...prev, [s.no]: false }))
                          }}
                        >
                          {editing[s.no] ? '完成编辑' : '编辑正文'}
                        </Button>
                        <Button type="button" onClick={() => void save(s)} disabled={busy || !s.text.trim()}>
                          保存本段
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => openRerun(s)}
                          disabled={busy || !s.text.trim()}
                          title="重渲染前先收一次反馈，落库到 rerun_feedback"
                        >
                          重渲染本段
                        </Button>
                        <input
                          className="input"
                          placeholder="改写指令（如：更克制、缩短到 3 行）"
                          value={instr[s.no] ?? ''}
                          onChange={(e) => setInstr({ ...instr, [s.no]: e.target.value })}
                        />
                        <Button type="button" variant="ghost" onClick={() => void rewrite(s.no)} disabled={busy}>
                          AI 改写
                        </Button>
                      </>
                    ) : (
                      <>
                        <span className="muted">正在看 V{rev} 旧版（只读）</span>
                        <Button type="button" variant="ghost" onClick={() => setSelectedRev((prev) => ({ ...prev, [s.no]: s.rev }))}>
                          回到当前版
                        </Button>
                      </>
                    )}
                    <span style={{ marginLeft: 'auto' }} className="muted small">
                      {s.rev >= 2 ? `已保留 ${knownRevs(projectPath, s.no).length} 个版本正文` : '该段只有一版'}
                    </span>
                  </div>
                </article>
              )
            })}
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

      <RerunFeedbackDialog
        open={rerunTarget !== null}
        target={rerunTarget}
        projectPath={projectPath}
        {...(episodeId ? { episodeId } : {})}
        onClose={() => setRerunTarget(null)}
        onConfirmed={onRerunConfirmed}
      />

      <RefOverrideDialog
        open={refDialogNo !== null}
        segmentNo={refDialogNo ?? 0}
        assets={assetLib}
        value={dialogValue}
        maxImages={maxRefs}
        busy={refSaving}
        onCancel={() => setRefDialogNo(null)}
        onSave={(refs) => {
          if (refDialogNo !== null) void saveRefOverride(refDialogNo, refs)
        }}
      />

      <StoryboardFrameDialog
        open={boardShot !== null}
        projectPath={projectPath}
        shot={boardShot}
        assets={assetLib}
        onClose={() => setBoardShot(null)}
        onChanged={() => void load()}
      />
    </section>
  )
}
