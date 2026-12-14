import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import { Chips } from '../ui/wallUi'
import { isTopOverlay, nextOverlayId, popOverlay, pushOverlay, shouldHandleEscape } from '../ui/modalKeys'
import { useFirstFrame } from '../ui/thumb'
import { formatSec } from '../ui/charts'
import { buildSegmentCards } from './generateWall'
import type { ApprovalLike, GenTaskLike, SegmentCard, SegmentLike } from './generateWall'
import { APPROVAL_FILTERS, approvalStats, filterApprovals, isTypingTarget, shortcutOf, stepIndex } from './approvalWall'
import type { ApprovalFilter } from './approvalWall'
import { useEpisode } from './EpisodeContext'

function verdictBadge(card: SegmentCard): { text: string; cls: string } {
  if (card.verdict === 'pass') return { text: '已通过', cls: 'b-ok' }
  if (card.verdict === 'reject') return { text: '已驳回', cls: 'b-bad' }
  if (!card.file) return { text: '缺成片', cls: 'b-idle' }
  return { text: '待审', cls: 'b-wait' }
}

export function ApprovalPage({ project }: { project: Project | null }): React.JSX.Element {
  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const epScope = episodeId ? { episodeId } : {}
  const [cards, setCards] = useState<SegmentCard[]>([])
  const [filter, setFilter] = useState<ApprovalFilter>('pending')
  const [selectedNo, setSelectedNo] = useState<number | null>(null)
  const [notes, setNotes] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)
  const noteRef = useRef<HTMLInputElement | null>(null)
  const reqIdRef = useRef(0)
  const [zoom, setZoom] = useState(false)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const reqId = ++reqIdRef.current
    const [sb, gen, appr] = await Promise.all([
      window.dc.storyboard.get({ projectPath, ...epScope }),
      window.dc.generation.list({ projectPath, ...epScope }),
      window.dc.approval.list({ projectPath, ...epScope })
    ])
    if (reqId !== reqIdRef.current) return
    if (sb.ok && gen.ok && appr.ok) {
      setCards(
        buildSegmentCards({
          segments: sb.data.segments as unknown as SegmentLike[],
          tasks: gen.data as unknown as GenTaskLike[],
          approvals: appr.data as unknown as ApprovalLike[]
        })
      )
    } else {
      setCards([])
      const failed = [sb, gen, appr].find((r) => !r.ok)
      if (failed && !failed.ok) toast.error(`${failed.error.code}: ${failed.error.message}`)
    }
  }

  useEffect(() => {
    void load()
    return () => {
      reqIdRef.current++
    }
  }, [projectPath, episodeId])

  // 切集：驳回原因与选中段都属于上一集，清掉避免误带到新集同号段
  useEffect(() => {
    setNotes({})
    setSelectedNo(null)
  }, [episodeId])

  const stats = useMemo(() => approvalStats(cards), [cards])
  const filtered = useMemo(() => filterApprovals(cards, filter), [cards, filter])
  const selected = filtered.find((c) => c.no === selectedNo) ?? filtered[0] ?? null

  // 选中项落到当前筛选里：没选或选中的被筛掉时，默认第一张
  useEffect(() => {
    if (filtered.length === 0) {
      if (selectedNo !== null) setSelectedNo(null)
      return
    }
    if (!filtered.some((c) => c.no === selectedNo)) setSelectedNo(filtered[0]?.no ?? null)
  }, [filtered, selectedNo])

  /** 在资源管理器里定位成片 / 打开本集成片目录 */
  const revealClip = async (file: string | null): Promise<void> => {
    if (!file) {
      toast.warn('这一段还没有成片')
      return
    }
    const r = await window.dc.app.revealPath({ projectPath, relPath: file })
    if (!r.ok) toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const openEpisodeFolder = async (): Promise<void> => {
    const epNo = scope.currentEpisode?.no ?? 1
    const rel = `生成/第${String(epNo).padStart(2, '0')}集`
    const r = await window.dc.app.revealPath({ projectPath, relPath: rel })
    if (r.ok) return
    if (r.error.code === 'NOT_FOUND') {
      toast.warn(`还没有成片目录：${rel}（先去「生成」页跑一段）`)
      return
    }
    toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const submit = async (segmentNo: number, verdict: 'pass' | 'reject'): Promise<void> => {
    if (!projectPath) return
    const note = (notes[segmentNo] ?? '').trim()
    if (verdict === 'reject' && !note) {
      toast.warn(`驳回第 ${segmentNo} 段要写原因`)
      noteRef.current?.focus()
      return
    }
    const index = filtered.findIndex((c) => c.no === segmentNo)
    const next = filtered[index + 1] ?? filtered[index - 1]
    setBusy(true)
    const r = await window.dc.approval.submit({
      projectPath,
      ...epScope,
      segmentNo,
      verdict,
      ...(note ? { note } : {})
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`第 ${segmentNo} 段已${verdict === 'pass' ? '通过' : '驳回'}`)
      setNotes((prev) => {
        const copy = { ...prev }
        delete copy[segmentNo]
        return copy
      })
      if (next) setSelectedNo(next.no)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const batchPass = async (): Promise<void> => {
    if (!projectPath) return
    setBusy(true)
    const r = await window.dc.approval.batchPass({ projectPath, ...epScope })
    setBusy(false)
    if (r.ok) {
      toast.ok(`批量通过 ${r.data.passed} 段，跳过 ${r.data.skipped} 段`)
      setSelectedNo(null)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  // 全屏放大层纳入弹层栈：Esc 只关最顶层且屏蔽输入法组合态
  useEffect(() => {
    if (!zoom) return
    const overlayId = pushOverlay(nextOverlayId('approval-zoom'))
    const onKey = (e: KeyboardEvent): void => {
      if (shouldHandleEscape(e) && isTopOverlay(overlayId)) {
        e.preventDefault()
        e.stopPropagation()
        setZoom(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      popOverlay(overlayId)
      window.removeEventListener('keydown', onKey)
    }
  }, [zoom])

  // 键盘：J/K 切段，A 通过，R 驳回（输入框里不触发）
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || e.keyCode === 229) return
      if (busy) return
      const el = e.target as HTMLElement | null
      if (isTypingTarget(el?.tagName ?? '', el?.isContentEditable ?? false)) return
      const action = shortcutOf(e.key)
      if (!action) return
      e.preventDefault()
      if (action === 'next' || action === 'prev') {
        const idx = filtered.findIndex((c) => c.no === selectedNo)
        const target = filtered[stepIndex(idx, action === 'next' ? 1 : -1, filtered.length)]
        if (target) setSelectedNo(target.no)
        return
      }
      if (!selected) return
      if (action === 'pass') {
        if (!selected.file) {
          toast.warn(`第 ${selected.no} 段还没有成片，不能通过`)
          return
        }
        void submit(selected.no, 'pass')
      } else if (action === 'reject') {
        if (!selected.file) {
          toast.warn(`第 ${selected.no} 段还没有成片，不能驳回`)
          return
        }
        void submit(selected.no, 'reject')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [filtered, selectedNo, selected, notes, busy])

  if (!project) {
    return (
      <section className="panel">
        <h2>审批</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>逐段审批</h2>
      <p className="subtitle">
        看每段最新成片，通过或驳回；驳回必须写原因。键盘 J / K 切段、A 通过、R 驳回。
      </p>
      <div className="wall-head">
        <Chips
          value={filter}
          options={APPROVAL_FILTERS}
          onChange={(v) => {
            setFilter(v)
            setSelectedNo(null)
          }}
        />
        <Button type="button" variant="ghost" onClick={() => void batchPass()} disabled={busy}>
          整批通过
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
        <span className="wall-summary">
          共 {stats.total} 段：通过 {stats.passed} · 驳回 {stats.rejected} · 待审 {stats.pending}
          {stats.noClip > 0 ? `（其中 ${stats.noClip} 段还没有成片）` : ''}
        </span>
      </div>

      {cards.length === 0 ? (
        <EmptyState title="还没有可审批的分段" hint="先在「分镜」页生成分段，再到「生成」页跑出成片。" />
      ) : filtered.length === 0 ? (
        <EmptyState
          title={filter === 'pending' ? '没有待审的段了' : '当前筛选下没有段'}
          hint={filter === 'pending' ? '全部审完，可以到「报告」页导出交付物。' : '换个筛选看看。'}
          action={<Button type="button" onClick={() => setFilter('all')}>看全部</Button>}
        />
      ) : (
        <div className="approval-split">
          <div className="approval-wall" role="list">
            {filtered.map((card) => (
              <ApprovalTile
                key={card.no}
                card={card}
                selected={selected?.no === card.no}
                busy={busy}
                onSelect={() => setSelectedNo(card.no)}
                onPass={() => void submit(card.no, 'pass')}
                onReject={() => {
                  setSelectedNo(card.no)
                  if (!(notes[card.no] ?? '').trim()) {
                    toast.warn(`先给第 ${card.no} 段写驳回原因`)
                    window.setTimeout(() => noteRef.current?.focus(), 0)
                    return
                  }
                  void submit(card.no, 'reject')
                }}
              />
            ))}
          </div>

          <aside className="approval-preview">
            {selected ? (
              <>
                <div className="preview-head">
                  <strong>段 {String(selected.no).padStart(2, '0')}</strong>
                  <span className={`badge ${verdictBadge(selected).cls}`}>{verdictBadge(selected).text}</span>
                  <span className="muted small">v{selected.version || '—'}</span>
                  <span className="spacer" />
                  {selected.file ? (
                    <button type="button" className="btn btn-ghost preview-zoom" onClick={() => setZoom(true)}>
                      全屏预览
                    </button>
                  ) : null}
                </div>
                {selected.file ? (
                  <>
                    <video
                      key={selected.file}
                      className="preview-video"
                      src={mediaUrl(selected.file)}
                      controls
                      preload="metadata"
                    />
                    <button type="button" className="preview-expand" onClick={() => setZoom(true)}>
                      放大
                    </button>
                  </>
                ) : (
                  <p className="inline-note">该段还没有成片。到「生成」页出片后再回来审批。</p>
                )}
                <div className="preview-meta">
                  <span>时长 {formatSec(selected.durSec)}</span>
                  <span className="muted">
                    {[selected.file ? '成片就绪' : '缺成片', selected.versionCount > 1 ? `共 ${selected.versionCount} 版` : '']
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </div>
                {selected.verdict ? (
                  <p className="inline-note">
                    已裁决：{selected.verdict === 'pass' ? '通过' : '驳回'}
                    {selected.note ? ` · ${selected.note}` : ''}
                  </p>
                ) : (
                  <div>
                    <div className="section-title">驳回原因（驳回必填）</div>
                    <input
                      ref={noteRef}
                      className="input"
                      placeholder="例如：人物脸崩、字幕穿帮"
                      value={notes[selected.no] ?? ''}
                      onChange={(e) => setNotes({ ...notes, [selected.no]: e.target.value })}
                      style={{ width: '100%' }}
                    />
                  </div>
                )}
                <div className="preview-actions">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={busy || !selected.file || selected.verdict === 'pass'}
                    onClick={() => void submit(selected.no, 'pass')}
                  >
                    通过 <kbd className="kbd">A</kbd>
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    disabled={busy || !selected.file || selected.verdict === 'reject'}
                    onClick={() => void submit(selected.no, 'reject')}
                  >
                    驳回 <kbd className="kbd">R</kbd>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={!selected.file}
                    onClick={() => void revealClip(selected.file)}
                    data-open-folder
                    title="在资源管理器里定位这条成片"
                  >
                    打开文件夹
                  </Button>
                </div>
                <p className="inline-note keyhint">
                  <kbd className="kbd">J</kbd>
                  <kbd className="kbd">K</kbd> 切换段 · <kbd className="kbd">A</kbd> 通过 · <kbd className="kbd">R</kbd> 驳回
                </p>
          
      {zoom && selected?.file ? (
        <div className="video-modal" role="dialog" aria-modal="true" aria-label={`第 ${selected.no} 段预览`}>
          <div className="video-modal-head">
            <strong>段 {String(selected.no).padStart(2, '0')}</strong>
            <span className={`badge ${verdictBadge(selected).cls}`}>{verdictBadge(selected).text}</span>
            <span className="spacer" />
            <button type="button" className="btn btn-ghost" onClick={() => setZoom(false)}>
              关闭
            </button>
          </div>
          <video className="video-modal-player" src={mediaUrl(selected.file)} controls autoPlay preload="metadata" />
          <div className="video-modal-foot">
            <input
              className="input"
              placeholder="驳回原因（驳回必填）"
              value={notes[selected.no] ?? ''}
              onChange={(e) => setNotes({ ...notes, [selected.no]: e.target.value })}
              style={{ maxWidth: 320 }}
            />
            <button type="button" className="btn btn-primary" onClick={() => void submit(selected.no, 'pass')}>
              通过
            </button>
            <button type="button" className="btn btn-ghost reject" onClick={() => void submit(selected.no, 'reject')}>
              驳回
            </button>
          </div>
        </div>
      ) : null}
    </>
            ) : (
              <p className="inline-note">选一张卡片看预览。</p>
            )}
          </aside>
        </div>
      )}
    </section>
  )
}

function ApprovalTile({
  card,
  selected,
  busy,
  onSelect,
  onPass,
  onReject
}: {
  card: SegmentCard
  selected: boolean
  busy: boolean
  onSelect: () => void
  onPass: () => void
  onReject: () => void
}): React.JSX.Element {
  const { src, ref } = useFirstFrame(card.file)
  const badge = verdictBadge(card)
  return (
    <div
      className={selected ? 'approval-card sel' : 'approval-card'}
      role="listitem"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onSelect()
      }}
      title={`第 ${card.no} 段`}
    >
      <div className="ac-thumb" ref={ref}>
        {src ? <img src={src} alt={`段 ${card.no} 首帧`} loading="lazy" /> : null}
        {!src ? (
          <span className={card.file ? 'ph-play' : 'ph-play is-empty'} aria-hidden="true">
            <svg width="10" height="10" viewBox="0 0 10 10" focusable="false">
              <path d="M3 1.8 8 5l-5 3.2z" fill="currentColor" />
            </svg>
          </span>
        ) : null}
        <span className="seg-no">段 {String(card.no).padStart(2, '0')}</span>
        <span className={`badge ${badge.cls}`}>{badge.text}</span>
        <span className="dur">{formatSec(card.durSec)}</span>
      </div>
      <div className="ac-foot">
        <span className={`dot`} style={{ background: selected ? 'var(--accent)' : 'var(--line)' }} />
        <span className="muted small">{card.file ? (card.verdict === 'pass' ? '已通过' : card.verdict === 'reject' ? '已驳回' : '待审') : '缺成片'}</span>
        <Button
          type="button"
          variant="ghost"
          disabled={busy || !card.file || card.verdict === 'pass'}
          onClick={(e) => {
            e.stopPropagation()
            onPass()
          }}
        >
          通过
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy || !card.file || card.verdict === 'reject'}
          onClick={(e) => {
            e.stopPropagation()
            onReject()
          }}
        >
          驳回
        </Button>
      </div>
      {card.state === 'running' ? <div className="progress thin"><div className="progress-fill" style={{ width: '62%' }} /></div> : null}
      {card.errorCode ? <div className="ac-err">{card.errorMessage ?? card.errorCode}</div> : null}
    </div>
  )
}
