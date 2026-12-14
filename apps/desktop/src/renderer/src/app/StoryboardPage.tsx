import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_EPISODE_DURATION_PRESET,
  PENDING_SCENE,
  episodeDurationPresetOrDefault
} from '@dc/contracts'
import type { EpisodeDurationPreset, Project, ScriptPaceMode, ShotDraft } from '@dc/contracts'
import { Button, Input, Select, Tag } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { Modal, confirmDialog, toast } from '../ui/feedback'
import { VirtualList } from '../ui/Table'
import { Drawer, Pager } from '../ui/wallUi'
import { pageSlice } from '../ui/wall'
import { Frame, trackStyle } from '../ui/visual'
import { firstExistingRef, invalidateSegmentRef, useSegmentRefs } from '../ui/segmentRefs'
import { useEpisode } from './EpisodeContext'
import {
  bubbleFits,
  colorVar,
  generationLabel,
  resolveShotSceneRef,
  round4,
  rulerTicks,
  segmentSceneNames,
  segmentSeconds,
  shotSceneName,
  shotSizeLabel,
  speakerTone,
  statusLabel,
  statusTone,
  trackLayout
} from './visualTimeline'
import type { SegmentLike, ShotLike } from './visualTimeline'

interface Row {
  segmentNo: number
  no: number
  sceneIndex: number
  durSec: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
  /** 台词分类：dialogue / vo / inner / action（保存时原样带回，避免心声被当成对白） */
  lineKind?: string | null
  sound: string | null
}

interface GenTaskLike {
  segmentNo: number
  version: number
  state: string
  file: string | null
}

interface Result {
  segments: number
  shots: number
  totalSec: number
  notes: string[]
}

const PAGE_SIZES = [8, 12, 20]

/** 把项目比例（9:16 / 16:9）转成 CSS aspect-ratio */
function frameAspect(aspect: string | null | undefined): string {
  const m = /^(\d+)\s*[:：]\s*(\d+)$/.exec((aspect ?? '').trim())
  return m ? `${m[1]} / ${m[2]}` : '16 / 9'
}

const STATUS_TAG: Record<string, string> = {
  ok: 'tag-ok',
  wait: 'tag-warn',
  run: 'tag-run',
  idle: 'tag',
  bad: 'tag-danger'
}

/** 抽屉/表格改一个镜头时，只把改到的字段同步给 rows / segments，时间线才能实时变。 */
function shotPatch(p: Partial<ShotDraft>): Partial<ShotLike> {
  const out: Partial<ShotLike> = {}
  if (p.sceneIndex !== undefined) out.sceneIndex = p.sceneIndex
  if (p.size !== undefined) out.size = p.size
  if (p.camera !== undefined) out.camera = p.camera
  if (p.visual !== undefined) out.visual = p.visual
  if (p.line !== undefined) out.line = p.line
  if (p.speaker !== undefined) out.speaker = p.speaker
  if (p.sound !== undefined) out.sound = p.sound
  if (p.durSec !== undefined) out.durSec = p.durSec
  return out
}

export function StoryboardPage({ project }: { project: Project | null }): React.JSX.Element {
  const [segments, setSegments] = useState<SegmentLike[]>([])
  const [preview, setPreview] = useState<{ url: string; alt: string } | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  const [draft, setDraft] = useState<ShotDraft[]>([])
  const [genFiles, setGenFiles] = useState<Record<number, string>>({})
  const [charOrder, setCharOrder] = useState<Record<string, number>>({})
  const [sceneNames, setSceneNames] = useState<string[]>([])
  const [refRev, setRefRev] = useState(0)
  const [view, setView] = useState<'timeline' | 'table'>('timeline')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(12)
  const [editIdx, setEditIdx] = useState<number | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [from, setFrom] = useState('1')
  const [to, setTo] = useState('1')
  const [paceMode, setPaceMode] = useState<ScriptPaceMode>('drama')
  const [durationPreset, setDurationPreset] = useState<EpisodeDurationPreset>(DEFAULT_EPISODE_DURATION_PRESET)
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<{ level: string; code: string; message: string }[]>([])
  const [summary, setSummary] = useState<{ errors: number; warnings: number } | null>(null)
  const [locked, setLocked] = useState(false)
  const [version, setVersion] = useState(0)

  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const visibleSegments = useMemo(() => pageSlice(segments, page, size), [segments, page, size])
  const refNos = useMemo(
    () => visibleSegments.filter((s) => !genFiles[s.no]).map((s) => s.no),
    [visibleSegments, genFiles]
  )
  const refsByNo = useSegmentRefs(projectPath, refNos, undefined, episodeId, refRev)

  const reqIdRef = useRef(0)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const reqId = ++reqIdRef.current
    const ep = episodeId ? { episodeId } : {}
    const [sb, gen, sc] = await Promise.all([
      window.dc.storyboard.get({ projectPath, ...ep }),
      window.dc.generation.list({ projectPath, ...ep }),
      window.dc.script.get({ projectPath, ...ep })
    ])
    if (reqId !== reqIdRef.current) return
    if (!sb.ok) {
      toast.error(`${sb.error.code}: ${sb.error.message}`)
      return
    }
    const segs = sb.data.segments as unknown as SegmentLike[]
    const flat: Row[] = segs.flatMap((s) =>
      s.shots.map((sh) => ({
        segmentNo: s.no,
        no: sh.no,
        sceneIndex: sh.sceneIndex ?? 1,
        durSec: sh.durSec,
        size: sh.size ?? null,
        camera: sh.camera ?? null,
        visual: sh.visual,
        line: sh.line ?? null,
        speaker: sh.speaker ?? null,
        lineKind: sh.lineKind ?? null,
        sound: sh.sound ?? null
      }))
    )
    setSegments(segs)
    setLocked(segs.length > 0 && segs.every((s) => s.status === 'locked'))
    setVersion(segs.reduce((a, s) => Math.max(a, s.version), 0))
    setRows(flat)
    setDraft(
      flat.map((s) => ({
        sceneIndex: s.sceneIndex,
        size: s.size ?? undefined,
        camera: s.camera ?? undefined,
        visual: s.visual,
        line: s.line ?? undefined,
        speaker: s.speaker ?? undefined,
        kind: (s.lineKind ?? undefined) as ShotDraft['kind'],
        sound: s.sound ?? undefined,
        durSec: s.durSec
      }))
    )
    if (gen.ok) {
      const files: Record<number, string> = {}
      const latest: Record<number, number> = {}
      for (const t of gen.data as unknown as GenTaskLike[]) {
        if (t.state !== 'done' || !t.file) continue
        if ((latest[t.segmentNo] ?? -1) > t.version) continue
        latest[t.segmentNo] = t.version
        files[t.segmentNo] = t.file
      }
      setGenFiles(files)
    } else {
      setGenFiles({})
    }
    // 说话人颜色跟剧本页角色顺序对齐，同时读取本集场景表供单镜头切场景使用
    if (sc.ok && sc.data) {
      const doc = sc.data as {
        structured?: {
          extraction?: {
            paceMode?: ScriptPaceMode
            durationPreset?: EpisodeDurationPreset
            characters?: { name: string; aliases?: string[] }[]
            scenes?: { name?: string }[]
          }
        } | null
      }
      setPaceMode(doc.structured?.extraction?.paceMode ?? 'drama')
      setDurationPreset(
        episodeDurationPresetOrDefault(doc.structured?.extraction?.durationPreset ?? DEFAULT_EPISODE_DURATION_PRESET)
      )
      const map: Record<string, number> = {}
      ;(doc.structured?.extraction?.characters ?? []).forEach((c, i) => {
        map[c.name] = i
        for (const a of c.aliases ?? []) map[a] = i
      })
      setCharOrder(map)
      setSceneNames((doc.structured?.extraction?.scenes ?? []).map((s, i) => (s.name ?? '').trim() || `场景 ${i + 1}`))
    } else {
      setCharOrder({})
      setSceneNames([])
    }
    setEditIdx((cur) => (cur !== null && cur < flat.length ? cur : null))
  }

  useEffect(() => {
    void load()
    return () => {
      reqIdRef.current++
    }
  }, [projectPath, episodeId])

  const run = async (mode: 'all' | 'batch'): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.storyboard.generate({
      projectPath: project.path,
      ...(episodeId ? { episodeId } : {}),
      mode,
      ...(paceMode === 'drama' ? { durationPreset } : {}),
      ...(mode === 'batch' ? { sceneFrom: Number(from), sceneTo: Number(to) } : {})
    })
    setBusy(false)
    if (r.ok) {
      setResult(r.data)
      toast.ok(`已生成：${r.data.segments} 段 / ${r.data.shots} 镜 / ${r.data.totalSec}s`)
      for (const s of segments) invalidateSegmentRef(project.path, episodeId, undefined, s.no)
      setRefRev((v) => v + 1)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const save = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.storyboard.save({
      projectPath: project.path,
      ...(episodeId ? { episodeId } : {}),
      shots: draft
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已保存：${r.data.segments} 段 / ${r.data.shots} 镜（自动重排）`)
      setEditIdx(null)
      for (const s of segments) invalidateSegmentRef(project.path, episodeId, undefined, s.no)
      setRefRev((v) => v + 1)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const lock = async (): Promise<void> => {
    if (!project) return
    const ok = await confirmDialog('锁版分镜', '锁版后本版本不可再改，会生成定稿快照。继续？')
    if (!ok) return
    setBusy(true)
    const r = await window.dc.storyboard.lock({ projectPath: project.path, ...(episodeId ? { episodeId } : {}) })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已锁版 v${r.data.version}（warn ${r.data.warnings}）`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const validate = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.storyboard.validate({ projectPath: project.path, ...(episodeId ? { episodeId } : {}) })
    setBusy(false)
    if (r.ok) {
      setIssues(r.data.issues)
      setSummary({ errors: r.data.errors, warnings: r.data.warnings })
      toast.ok(`校验完成：${r.data.errors} error / ${r.data.warnings} warn`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const patch = (i: number, p: Partial<ShotDraft>): void => {
    const next = draft.slice()
    next[i] = { ...next[i]!, ...p }
    setDraft(next)
    const meta = rows[i]
    if (!meta) return
    const delta = shotPatch(p)
    setRows(rows.map((r, j) => (j === i ? ({ ...r, ...delta } as Row) : r)))
    setSegments(
      segments.map((s) =>
        s.no === meta.segmentNo
          ? { ...s, shots: s.shots.map((sh) => (sh.no === meta.no ? { ...sh, ...delta } : sh)) }
          : s
      )
    )
  }

  const removeShot = (i: number): void => {
    const next = draft.slice()
    next.splice(i, 1)
    setDraft(next)
    const meta = rows[i]
    const nextRows = rows.slice()
    nextRows.splice(i, 1)
    setRows(nextRows)
    if (meta) {
      setSegments(
        segments.map((s) =>
          s.no === meta.segmentNo ? { ...s, shots: s.shots.filter((sh) => sh.no !== meta.no) } : s
        )
      )
    }
    setEditIdx(null)
  }

  const addShot = (): void => {
    const lastScene = draft[draft.length - 1]?.sceneIndex ?? rows[rows.length - 1]?.sceneIndex ?? 1
    setDraft([...draft, { sceneIndex: lastScene, visual: '新镜头', size: '中景', durSec: 3 }])
    setRows([
      ...rows,
      {
        segmentNo: 0,
        no: 0,
        sceneIndex: lastScene,
        durSec: 3,
        size: '中景',
        camera: null,
        visual: '新镜头',
        line: null,
        speaker: null,
        sound: null
      }
    ])
    setView('table')
    toast.info('新镜头已加到列表末尾；保存后按 15s 自动重排分段')
  }

  const openShot = (segNo: number, shotNo: number): void => {
    const idx = rows.findIndex((r) => r.segmentNo === segNo && r.no === shotNo)
    if (idx >= 0) setEditIdx(idx)
  }

  const totalShots = draft.length
  const totalSec = segments.reduce((a, s) => a + (Number(s.timing?.actualSec) || 0), 0)
  const pendingSceneNos = segments.filter((s) => s.scene === PENDING_SCENE).map((s) => s.no)
  const editRow = editIdx !== null ? rows[editIdx] : undefined
  const editDraft = editIdx !== null ? draft[editIdx] : undefined

  if (!project) {
    return (
      <section className="panel">
        <h2>分镜</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <div className="page-head">
        <div>
          <h2>分镜</h2>
          <p className="subtitle">
            整镜装段（15s 容器、内容窗 −0.5s，前后各留 0.25s）；时间线按镜头时长铺轨道，点镜头可编辑。改时长或增删镜头后保存会自动重排，表格支持 1000+ 行虚拟滚动。
          </p>
        </div>
        <div className="vis-actions">
          <div className="vis-switch" role="tablist" aria-label="分镜视图">
            <button
              type="button"
              role="tab"
              aria-selected={view === 'timeline'}
              className={view === 'timeline' ? 'on' : ''}
              onClick={() => setView('timeline')}
            >
              时间线
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === 'table'}
              className={view === 'table' ? 'on' : ''}
              onClick={() => setView('table')}
            >
              表格
            </button>
          </div>
        </div>
      </div>

      <div className="vis-toolbar toolbar-sticky">
        <div className="toolbar-group">
          {paceMode === 'drama' ? (
            <Select
              aria-label="短剧单集目标时长"
              value={durationPreset}
              disabled={busy || locked}
              onChange={(e) => setDurationPreset(e.target.value as EpisodeDurationPreset)}
            >
              <option value="60s">60秒一集</option>
              <option value="120_180s">2–3分钟一集</option>
              <option value="unlimited">不限时长</option>
            </Select>
          ) : null}
          <Button type="button" onClick={() => void run('all')} disabled={busy || locked}>
            生成全片
          </Button>
          <Input value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: 68 }} aria-label="起始场" />
          <span className="muted">到</span>
          <Input value={to} onChange={(e) => setTo(e.target.value)} style={{ maxWidth: 68 }} aria-label="结束场" />
          <Button type="button" variant="ghost" onClick={() => void run('batch')} disabled={busy || locked}>
            生成本批
          </Button>
        </div>
        <span className="toolbar-divider" aria-hidden="true" />
        <div className="toolbar-group">
          <Button type="button" variant="ghost" onClick={addShot} disabled={locked}>
            ＋ 镜头
          </Button>
          <Button
            type="button"
            variant={!locked && draft.length > 0 ? 'primary' : 'default'}
            onClick={() => void save()}
            disabled={busy || draft.length === 0 || locked}
          >
            保存修改
          </Button>
          <Button type="button" variant="ghost" onClick={() => void validate()} disabled={busy}>
            校验
          </Button>
        </div>
        <span className="toolbar-divider" aria-hidden="true" />
        <div className="toolbar-group">
          <Button
            type="button"
            variant={locked ? 'ghost' : 'default'}
            onClick={() => void lock()}
            disabled={busy || draft.length === 0 || locked}
          >
            {locked ? `已锁版 v${version}` : '锁版'}
          </Button>
          {locked ? (
            <Tag tone="ok" dot>
              已定稿
            </Tag>
          ) : null}
        </div>
        <span className="muted num" style={{ marginLeft: 'auto' }}>
          {segments.length} 段 / {totalShots} 镜
          {totalSec > 0 ? ` / 成片 ${totalSec.toFixed(1)}s` : ''}
        </span>
      </div>

      {pendingSceneNos.length > 0 ? (
        <div className="callout callout-warn" style={{ marginTop: 10 }}>
          第 <span className="num">{pendingSceneNos.join('、')}</span> 段场景未确认（已标为「{PENDING_SCENE}」）：请点开镜头确认 sceneIndex 或到剧本页补场景；
          生成入口会把这些段当缺场景拒绝。
        </div>
      ) : null}

      {result?.notes.length ? (
        <div className="callout callout-info" style={{ marginTop: 10 }}>
          <strong>建议确认</strong>
          <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
            {result.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {summary ? (
        <div
          className={summary.errors > 0 || summary.warnings > 0 ? 'callout callout-warn' : 'callout callout-info'}
          style={{ marginTop: 10 }}
        >
          <strong className="num">
            校验结果：{summary.errors} error / {summary.warnings} warn
          </strong>
          {issues.length === 0 ? (
            <span className="muted" style={{ marginLeft: 8 }}>
              没有发现问题。
            </span>
          ) : (
            <ul className="issue-list" style={{ margin: '6px 0 0' }}>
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
        <EmptyState title="还没有分镜" hint="先完成剧本结构化抽取，再点“生成全片”；也可以先在表格里手动加镜头。" />
      ) : view === 'timeline' ? (
        <>
          <div className="vis-tl">
            {visibleSegments.map((seg) => {
              const total = segmentSeconds(seg)
              const genLabel = generationLabel(Number(seg.timing?.contentSec), project.fps)
              const blocks = trackLayout(seg.shots, total)
              const segRefs = refsByNo[seg.no]?.refs
              const fallbackRef = firstExistingRef(segRefs)
              const segScenes = segmentSceneNames(seg, sceneNames)
              const multiScene = segScenes.length > 1
              return (
                <article key={seg.no} className={seg.status === 'locked' ? 'vis-tl-seg locked' : 'vis-tl-seg'}>
                  <div className="vis-tl-head">
                    <strong>第 {seg.no} 段</strong>
                    <span className={`tag ${STATUS_TAG[statusTone(seg.status)] ?? 'tag'}`}>{statusLabel(seg.status)}</span>
                    {segScenes.length > 0 ? (
                      segScenes.map((scName, sIdx) => (
                        <span
                          key={`${scName}-${sIdx}`}
                          className={scName === PENDING_SCENE ? 'tag tag-warn' : 'tag'}
                          title={
                            multiScene
                              ? `本段含 ${segScenes.length} 个场景（按镜头切换）：${segScenes.join(' → ')}`
                              : '本段场景：参考图按 场景 → 角色 → 道具 排序'
                          }
                        >
                          {sIdx > 0 ? `→ ${scName}` : scName}
                        </span>
                      ))
                    ) : (
                      <span className="tag tag-danger" title="本段没有场景，生成会被拒绝">
                        缺场景
                      </span>
                    )}
                    {genLabel ? (
                      <span className="muted" title="生成时长 = 本段内容时长 + 前后各 0.25s 气口（共 0.5s），封顶 15s；工作流没有时长槽时以工作流默认值为准">
                        {genLabel}
                      </span>
                    ) : null}
                    <span className="muted">
                      {seg.shots.length} 镜 · v{seg.version}
                      {seg.timing?.contentSec ? ` · 内容窗 ${Number(seg.timing.contentSec).toFixed(2)}s` : ''}
                    </span>
                    <span className="spacer" />
                    <span className="muted">{round4(total)}s 容器</span>
                  </div>
                  <div className="vis-ruler" aria-hidden="true">
                    {rulerTicks(total).map((t) => (
                      <span key={t} style={{ left: `${(t / total) * 100}%` }}>
                        {round4(t)}s
                      </span>
                    ))}
                  </div>
                  <div
                    className="vis-track"
                    data-testid="storyboard-track"
                    data-frame-aspect={frameAspect(project?.aspect)}
                    style={{ '--frame-aspect': frameAspect(project?.aspect) } as React.CSSProperties}
                  >
                    {blocks.length === 0 ? (
                      <div className="vis-track-empty">本段还没有镜头 — 用「＋ 镜头」或先生成一批</div>
                    ) : (
                      blocks.map((b) => {
                        const idx = rows.findIndex((r) => r.segmentNo === seg.no && r.no === b.no)
                        const tone = b.speaker ? (charOrder[b.speaker] ?? speakerTone(b.speaker)) : 0
                        const toneColor = b.speaker ? colorVar(tone) : 'var(--muted)'
                        const label = `${seg.no}-${b.no}`
                        const shotScene = shotSceneName(b.sceneIndex, sceneNames)
                        const shotRef = resolveShotSceneRef(segRefs, shotScene) ?? fallbackRef
                        return (
                          <button
                            key={b.no}
                            type="button"
                            className={editIdx !== null && editIdx === idx ? 'vis-shot sel' : 'vis-shot'}
                            data-testid="storyboard-shot"
                            style={trackStyle(b.leftPct, b.widthPct)}
                            onClick={() => openShot(seg.no, b.no)}
                            title={`第 ${seg.no} 段 · 镜头 ${b.no}${shotScene ? ` · ${shotScene}` : ''} · ${shotSizeLabel(b.size)} · ${b.durSec}s${b.line ? ` · ${b.speaker ?? ''}：${b.line}` : ''}`}
                          >
                            <Frame
                              file={genFiles[seg.no] ?? null}
                              src={shotRef?.path ?? null}
                              alt={label}
                              placeholder={shotSizeLabel(b.size)}
                              onExpand={(url, alt) => setPreview({ url, alt })}
                            />
                            <span className="vis-shot-meta">
                              <span className="s">{shotSizeLabel(b.size)}</span>
                              <span className="t">{b.durSec}s</span>
                            </span>
                            {multiScene && shotScene ? (
                              <span className="vis-shot-scene" title={`所属场景：${shotScene}`}>
                                {shotScene}
                              </span>
                            ) : null}
                            {b.line ? (
                              bubbleFits(b.widthPct) ? (
                                <span className="vis-bubble">
                                  <i className="vis-dot" style={{ background: toneColor }} />
                                  {b.speaker ? <b style={{ color: toneColor, fontWeight: 600 }}>{b.speaker}</b> : null}
                                  <span className="bc">{b.line}</span>
                                </span>
                              ) : (
                                <span className="vis-bubble narrow" title={`${b.speaker ?? ''}：${b.line}`}>
                                  <i className="vis-dot" style={{ background: toneColor }} />
                                </span>
                              )
                            ) : b.speaker ? (
                              <span className="vis-shot-meta" title={b.speaker}>
                                <i className="vis-dot" style={{ background: toneColor }} />
                                <span className="s" style={{ color: toneColor, fontWeight: 500 }}>
                                  {b.speaker}
                                </span>
                              </span>
                            ) : null}
                          </button>
                        )
                      })
                    )}
                  </div>
                </article>
              )
            })}
          </div>
          <Pager
            page={page}
            total={segments.length}
            size={size}
            sizes={PAGE_SIZES}
            onPage={setPage}
            onSize={(s) => {
              setSize(s)
              setPage(1)
            }}
          />
        </>
      ) : (
        <div className="board">
          <div className="board-head">
            <span>段</span>
            <span>场景</span>
            <span>景别</span>
            <span>机位</span>
            <span>画面</span>
            <span>台词</span>
            <span>说话人</span>
            <span>时长</span>
            <span />
          </div>
          <VirtualList
            items={draft}
            rowHeight={40}
            height={460}
            render={(s, i) => (
              <div className="board-row">
                <span className="muted num">{rows[i]?.segmentNo ?? '-'}</span>
                {sceneNames.length > 0 ? (
                  <Select
                    aria-label="镜头场景"
                    value={String(s.sceneIndex ?? 1)}
                    onChange={(e) => patch(i, { sceneIndex: Number(e.target.value) })}
                    disabled={locked}
                  >
                    {sceneNames.map((name, idx) => (
                      <option key={`${name}-${idx}`} value={String(idx + 1)}>
                        {idx + 1}. {name}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <Input
                    type="number"
                    min={1}
                    aria-label="镜头场次号"
                    value={s.sceneIndex ?? 1}
                    onChange={(e) => patch(i, { sceneIndex: Math.max(1, Number(e.target.value) || 1) })}
                    disabled={locked}
                  />
                )}
                <Input value={s.size ?? ''} onChange={(e) => patch(i, { size: e.target.value })} />
                <Input value={s.camera ?? ''} onChange={(e) => patch(i, { camera: e.target.value })} />
                <Input value={s.visual} onChange={(e) => patch(i, { visual: e.target.value })} />
                <Input value={s.line ?? ''} onChange={(e) => patch(i, { line: e.target.value })} />
                <Input value={s.speaker ?? ''} onChange={(e) => patch(i, { speaker: e.target.value })} />
                <Input
                  type="number"
                  step="0.1"
                  value={s.durSec}
                  onChange={(e) => patch(i, { durSec: Number(e.target.value) })}
                />
                <Button type="button" variant="ghost" onClick={() => removeShot(i)} disabled={locked}>
                  删
                </Button>
              </div>
            )}
          />
        </div>
      )}

      <Drawer
        open={editIdx !== null && !!editDraft}
        title={editRow ? `第 ${editRow.segmentNo} 段 · 镜头 ${editRow.no}` : '镜头'}
        badge={editDraft ? <span className="tag">{editDraft.durSec}s</span> : undefined}
        onClose={() => setEditIdx(null)}
        footer={
          editIdx !== null ? (
            <>
              <Button type="button" variant="danger" onClick={() => removeShot(editIdx)} disabled={locked}>
                删除镜头
              </Button>
              <span style={{ flex: 1 }} />
              <Button type="button" onClick={() => setEditIdx(null)}>
                关闭
              </Button>
            </>
          ) : null
        }
      >
        {editDraft && editIdx !== null ? (
          <>
            <p className="inline-note">改动先落在草稿，点顶部「保存修改」统一落库并按 15s 自动重排；同一段内每个镜头可指定不同场景。</p>
            <div className="vis-field">
              <label htmlFor="vis-scene">所属场景</label>
              {sceneNames.length > 0 ? (
                <Select
                  id="vis-scene"
                  value={String(editDraft.sceneIndex ?? 1)}
                  onChange={(e) => patch(editIdx, { sceneIndex: Number(e.target.value) })}
                  disabled={locked}
                >
                  {sceneNames.map((name, idx) => (
                    <option key={`${name}-${idx}`} value={String(idx + 1)}>
                      第 {idx + 1} 场 · {name}
                    </option>
                  ))}
                </Select>
              ) : (
                <Input
                  id="vis-scene"
                  type="number"
                  min={1}
                  value={editDraft.sceneIndex ?? 1}
                  onChange={(e) => patch(editIdx, { sceneIndex: Math.max(1, Number(e.target.value) || 1) })}
                  disabled={locked}
                />
              )}
              <label htmlFor="vis-size">景别</label>
              <Input id="vis-size" value={editDraft.size ?? ''} onChange={(e) => patch(editIdx, { size: e.target.value })} />
              <label htmlFor="vis-camera">机位</label>
              <Input id="vis-camera" value={editDraft.camera ?? ''} onChange={(e) => patch(editIdx, { camera: e.target.value })} />
              <label htmlFor="vis-dur">时长(s)</label>
              <Input
                id="vis-dur"
                type="number"
                step="0.1"
                value={editDraft.durSec}
                onChange={(e) => patch(editIdx, { durSec: Number(e.target.value) })}
              />
              <label htmlFor="vis-speaker">说话人</label>
              <Input id="vis-speaker" value={editDraft.speaker ?? ''} onChange={(e) => patch(editIdx, { speaker: e.target.value })} />
            </div>
            <div className="section-title">画面</div>
            <textarea
              className="prompt-editor"
              rows={4}
              value={editDraft.visual}
              onChange={(e) => patch(editIdx, { visual: e.target.value })}
            />
            <div className="section-title">台词</div>
            <textarea
              className="prompt-editor"
              rows={3}
              value={editDraft.line ?? ''}
              onChange={(e) => patch(editIdx, { line: e.target.value })}
              placeholder="无台词留空"
            />
            <div className="section-title">音效</div>
            <Input value={editDraft.sound ?? ''} onChange={(e) => patch(editIdx, { sound: e.target.value })} />
            {rows[editIdx]?.segmentNo ? (
              <p className="inline-note">该镜头的成片首帧来自第 {rows[editIdx]!.segmentNo} 段的生成视频；没有成片时显示参考图或景别占位。</p>
            ) : null}
          </>
        ) : null}
      </Drawer>
      <Modal open={preview !== null} title={preview?.alt ?? ''} wide onClose={() => setPreview(null)}>
        {preview ? <img className="shot-preview" src={preview.url} alt={preview.alt} /> : null}
      </Modal>
    </section>
  )
}
