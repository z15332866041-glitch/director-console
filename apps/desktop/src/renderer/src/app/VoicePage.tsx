import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Select, Tag } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { Chips, Drawer } from '../ui/wallUi'
import { mediaUrl } from '../ui/media'
import { toast } from '../ui/feedback'
import { AUDIO_RULES } from '../ui/roleRules'
import type { Importance } from '../ui/roleRules'
import { Waveform } from '../ui/charts'
import { useEpisode } from './EpisodeContext'
import { sampleValid } from './characterWall'
import {
  adoptableSec,
  buildVoiceCards,
  createDesignSlots,
  designErrorText,
  designProgress,
  failedSlotIndices,
  filterVoiceCards,
  IMPORTANCE_LABEL,
  mergeCandidates,
  nextSlotIndex,
  previewLimit,
  retryFailedSlots,
  voiceSummary,
  waveHeights,
  waveTone
} from './voiceWall'
import type { DesignSlot, VoiceCard, VoiceSampleLike } from './voiceWall'

interface VoiceRow {
  id: string
  character: string
  samplePath: string | null
  durationSec: number | null
  isLead: boolean
  priority: number
  notes: string | null
}

interface DesignCandidateRow {
  id: string
  characterId: string
  trialPath: string | null
  durationSec: number | null
  voiceId: string
  status: 'candidate' | 'adopted' | 'discarded' | 'expired'
  createdAt: string
}

type DesignPhase = 'idle' | 'edit' | 'generating' | 'candidates'

interface CharacterRow {
  id: string
  name: string
  importance: Importance
  aliases: string[]
  stats: { segments: number; shots: number; lines: number }
  samples: { id: string; path: string; durationSec: number; isLead: boolean; priority: number }[]
}

type VoiceFilter = 'all' | 'ok' | 'invalid' | 'none' | 'npc'

const VOICE_FILTERS: { key: VoiceFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'ok', label: '有效样本' },
  { key: 'invalid', label: '无效样本' },
  { key: 'none', label: '未绑' },
  { key: 'npc', label: 'NPC' }
]

const TONES: Record<'ok' | 'none' | 'bad', string> = { ok: 'tag tag-ok', none: 'tag', bad: 'tag tag-danger' }

export function VoicePage({ project }: { project: Project | null }): React.JSX.Element {
  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const [cards, setCards] = useState<VoiceCard[]>([])
  const [filter, setFilter] = useState<VoiceFilter>('all')
  const [query, setQuery] = useState('')
  const [replaceFor, setReplaceFor] = useState<string | null>(null)
  const [replaceAi, setReplaceAi] = useState<{ busy: boolean; prompt: string; preview: string; note: string }>({
    busy: false,
    prompt: '',
    preview: '',
    note: ''
  })
  const [sourcePath, setSourcePath] = useState('')
  const [duration, setDuration] = useState(10)
  const [isLead, setIsLead] = useState(false)
  const [busy, setBusy] = useState(false)
  const [target, setTarget] = useState<'h3' | 'seedance-2.0' | 'seedance-2.5'>('h3')
  const [alloc, setAlloc] = useState<
    {
      segmentNo: number
      speakers: string[]
      clips: { character: string; durationSec: number }[]
      totalSec: number
      missing: string[]
      target: string
      valid: boolean
      problem: string
    }[]
  >([])
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({})

  // 音色设计（参考音生成）：一直待在「音色」页，抽屉只是外壳
  const [designFor, setDesignFor] = useState<string | null>(null)
  const [designPhase, setDesignPhase] = useState<DesignPhase>('idle')
  const [designPrompt, setDesignPrompt] = useState('')
  const [designPreview, setDesignPreview] = useState('')
  const [designSource, setDesignSource] = useState<'stored' | 'template' | 'mixed'>('template')
  const [designSlots, setDesignSlots] = useState<DesignSlot[]>([])
  const [designCandidates, setDesignCandidates] = useState<DesignCandidateRow[]>([])
  const [designBusy, setDesignBusy] = useState(false)
  const [designError, setDesignError] = useState<string | null>(null)
  const [designDurations, setDesignDurations] = useState<Record<string, number>>({})
  const [designUnreadable, setDesignUnreadable] = useState<Record<string, true>>({})
  const designAudio = useRef<Map<string, HTMLAudioElement>>(new Map())
  /** 当前正在试听的候选；同一时间只允许一条在播 */
  const [playingDesignId, setPlayingDesignId] = useState<string | null>(null)
  const designToken = useRef(0)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const [v, c] = await Promise.all([
      window.dc.voice.list({ projectPath }),
      window.dc.character.list({ projectPath })
    ])
    const chars = (c.ok ? (c.data as unknown as CharacterRow[]) : []) ?? []
    const voice = v.ok
      ? (v.data as unknown as { characters: string[]; samples: VoiceRow[] })
      : { characters: [] as string[], samples: [] as VoiceRow[] }

    const importance: Record<string, Importance> = {}
    const samples: Record<string, VoiceSampleLike[]> = {}
    for (const ch of chars) {
      importance[ch.name] = ch.importance
      samples[ch.name] = (ch.samples ?? []).map((s) => ({
        id: s.id,
        path: s.path,
        durationSec: Number(s.durationSec) || 0,
        isLead: s.isLead
      }))
    }
    for (const s of voice.samples) {
      if (samples[s.character]?.length) continue
      if (!s.samplePath) continue
      samples[s.character] = [
        ...(samples[s.character] ?? []),
        { id: s.id, path: s.samplePath, durationSec: Number(s.durationSec) || 0, isLead: s.isLead }
      ]
    }
    const names = [...new Set([...voice.characters, ...chars.map((ch) => ch.name)])].filter(Boolean)
    setCards(buildVoiceCards({ names, importance, samples }))
  }

  useEffect(() => {
    void load()
  }, [projectPath])

  const filtered = useMemo(() => filterVoiceCards(cards, filter, query), [cards, filter, query])
  const stats = useMemo(() => voiceSummary(cards), [cards])

  const openReplace = (name: string): void => {
    const card = cards.find((c) => c.name === name)
    setReplaceFor(name)
    setSourcePath('')
    setDuration(10)
    setIsLead(card?.importance === 'lead')
  }

  const add = async (): Promise<void> => {
    if (!projectPath || !replaceFor) return
    if (!sourcePath.trim()) {
      toast.warn('先填音频文件绝对路径')
      return
    }
    setBusy(true)
    const r = await window.dc.voice.add({
      projectPath,
      character: replaceFor,
      sourcePath: sourcePath.trim(),
      durationSec: duration,
      isLead
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(
        duration >= 8
          ? `已绑定 ${replaceFor} ${duration}s 样本`
          : `已绑定 ${replaceFor} ${duration}s 样本（不足 8s，视为无效）`
      )
      setReplaceFor(null)
      setSourcePath('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 替换已有音色：AI 生成 1 条候选，确认后直接采用替换。 */
  const generateReplaceOne = async (): Promise<void> => {
    if (!projectPath || !replaceFor || replaceAi.busy) return
    setReplaceAi((prev) => ({ ...prev, busy: true, note: '正在生成 1 条候选…' }))
    const proposed = await window.dc.voice.designPropose({ projectPath, characterId: replaceFor })
    if (!proposed.ok) {
      setReplaceAi((prev) => ({ ...prev, busy: false, note: designErrorText(proposed.error) }))
      return
    }
    const prompt = replaceAi.prompt.trim() || proposed.data.prompt
    const preview = replaceAi.preview.trim() || proposed.data.previewText
    setReplaceAi((prev) => ({ ...prev, prompt, preview, note: '正在生成 1 条候选…' }))
    const made = await window.dc.voice.design({
      projectPath,
      characterId: replaceFor,
      prompt,
      previewText: preview,
      count: 1,
      ...(episodeId ? { episodeId } : {})
    })
    if (!made.ok || made.data.length === 0) {
      setReplaceAi((prev) => ({
        ...prev,
        busy: false,
        note: made.ok ? '接口没有返回候选音频，稍后重试' : designErrorText(made.error)
      }))
      return
    }
    const candidate = made.data[0]!
    // 时长由渲染层实测（拖入的候选音频读元数据），读不到就按建议 10s 提交，adopt 会再校验
    const measured = await measureAudioSeconds(candidate.trialPath)
    const durationSec = measured ?? 10
    const adopted = await window.dc.voice.designAdopt({ projectPath, candidateId: candidate.id, durationSec })
    setReplaceAi((prev) => ({ ...prev, busy: false, note: '' }))
    if (adopted.ok) {
      toast.ok(`已用 AI 生成的音色替换 ${replaceFor}`)
      setReplaceFor(null)
      void load()
    } else {
      setReplaceAi((prev) => ({
        ...prev,
        note: `生成的候选可用，但采用失败：${designErrorText(adopted.error)}。到角色卡「生成参考音」里采用`
      }))
    }
  }

  const remove = async (id: string): Promise<void> => {
    if (!projectPath) return
    const r = await window.dc.voice.remove({ projectPath, id })
    if (r.ok) {
      toast.ok('已解绑该样本')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const preview = (id: string): void => {
    const el = audioRefs.current[id]
    if (!el) return
    if (el.paused) void el.play().catch(() => toast.warn('这个音频文件读不到（可能已被移动）'))
    else el.pause()
  }

  const allocate = async (): Promise<void> => {
    if (!projectPath) return
    setBusy(true)
    const r = await window.dc.voice.allocateAll({ projectPath, target })
    setBusy(false)
    if (r.ok) {
      setAlloc(r.data)
      toast.ok(`已计算 ${r.data.length} 段参考音频分配`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const exportAudio = async (): Promise<void> => {
    if (!projectPath) return
    setBusy(true)
    const r = await window.dc.voice.exportAudio({ projectPath, target })
    setBusy(false)
    if (r.ok) toast.ok(`已导出 ${r.data.clips} 条配音轨 / ${r.data.segments} 段`)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /* ---------- 音色设计：propose → 串行生成 3 候选 → 试听/采用/丢弃 ---------- */

  const designLimit = previewLimit(designPreview)
  const progressInfo = designProgress(designSlots)
  const designFailed = failedSlotIndices(designSlots).length

  /** 一次性量候选音频时长（替换流程用）；读不到返回 null。 */
  const measureAudioSeconds = (trialPath: string | null | undefined): Promise<number | null> =>
    new Promise((resolve) => {
      if (!trialPath) return resolve(null)
      const el = new Audio(mediaUrl(trialPath))
      el.preload = 'metadata'
      const done = (value: number | null): void => resolve(value)
      el.addEventListener('loadedmetadata', () => {
        const measured = Number(el.duration)
        done(Number.isFinite(measured) && measured > 0 ? Math.round(measured * 10) / 10 : null)
      })
      el.addEventListener('error', () => done(null))
      el.load()
    })

  /** 用 new Audio 的 loadedmetadata 量真实时长；顺便留作试听实例。 */
  const measureDesignCandidate = (candidate: DesignCandidateRow): void => {
    if (!candidate.trialPath || designAudio.current.has(candidate.id)) return
    const el = new Audio(mediaUrl(candidate.trialPath))
    el.preload = 'metadata'
    el.addEventListener('loadedmetadata', () => {
      const measured = Number(el.duration)
      if (Number.isFinite(measured) && measured > 0) {
        setDesignDurations((prev) => ({ ...prev, [candidate.id]: Math.round(measured * 10) / 10 }))
      }
    })
    el.addEventListener('error', () => setDesignUnreadable((prev) => ({ ...prev, [candidate.id]: true })))
    el.addEventListener('ended', () => setPlayingDesignId((cur) => (cur === candidate.id ? null : cur)))
    el.addEventListener('pause', () => setPlayingDesignId((cur) => (cur === candidate.id ? null : cur)))
    designAudio.current.set(candidate.id, el)
    el.load()
  }

  const stopDesignAudio = (): void => {
    designAudio.current.forEach((el) => el.pause())
  }

  const openDesign = async (name: string): Promise<void> => {
    if (!projectPath) return
    if (designPhase === 'generating') {
      toast.warn('正在生成参考音，等这一批跑完再切换角色')
      return
    }
    const token = ++designToken.current
    setDesignFor(name)
    setDesignPhase('edit')
    setDesignBusy(false)
    setDesignError(null)
    setDesignSlots([])
    setDesignCandidates([])
    setDesignDurations({})
    setDesignUnreadable({})
    stopDesignAudio()
    designAudio.current.clear()

    const r = await window.dc.voice.designPropose({ projectPath, characterId: name })
    if (token !== designToken.current) return
    if (r.ok) {
      setDesignPrompt(r.data.prompt)
      setDesignPreview(r.data.previewText)
      setDesignSource(r.data.source)
    } else {
      setDesignError(designErrorText(r.error))
    }
    // 顺手清掉 7 天前的旧候选（已采用的是正式资产，不会被清）
    void window.dc.voice.designPrune({ projectPath })
  }

  const closeDesign = (): void => {
    if (designPhase === 'generating') {
      toast.warn('正在生成，等这一批跑完再关闭')
      return
    }
    designToken.current++
    stopDesignAudio()
    setDesignFor(null)
    setDesignPhase('idle')
  }

  const generateDesign = async (retry: boolean): Promise<void> => {
    if (!projectPath || !designFor || designBusy) return
    const prompt = designPrompt.trim()
    const preview = designPreview.trim()
    if (prompt.length < 20) {
      toast.warn('音色描述至少 20 字')
      return
    }
    if (preview.length < 10) {
      toast.warn('试听文本至少 10 字')
      return
    }
    const limit = previewLimit(preview)
    if (limit.disabled) {
      toast.warn(limit.reason)
      return
    }

    const token = designToken.current
    let slots = retry ? retryFailedSlots(designSlots) : createDesignSlots(3)
    setDesignSlots(slots)
    setDesignPhase('generating')
    setDesignError(null)
    setDesignBusy(true)
    const failures: string[] = []

    for (;;) {
      const index = nextSlotIndex(slots)
      if (index === null) break
      // 一次 IPC 只生成 1 条：串行、可显示 1/3…，失败也只影响这一条
      slots = slots.map((slot) => (slot.index === index ? { ...slot, status: 'running' as const } : slot))
      setDesignSlots(slots)
      const r = await window.dc.voice.design({
        projectPath,
        characterId: designFor,
        prompt,
        previewText: preview,
        count: 1,
        ...(episodeId ? { episodeId } : {})
      })
      if (token !== designToken.current) return
      if (r.ok && r.data.length > 0) {
        const created = r.data
        for (const candidate of created) measureDesignCandidate(candidate)
        setDesignCandidates((prev) => mergeCandidates(prev, created))
        slots = slots.map((slot) =>
          slot.index === index ? { ...slot, status: 'done' as const, candidateId: created[0]!.id } : slot
        )
      } else {
        const text = r.ok ? '接口没有返回候选音频，稍后重试' : designErrorText(r.error)
        failures.push(text)
        slots = slots.map((slot) => (slot.index === index ? { ...slot, status: 'failed' as const, error: text } : slot))
      }
      setDesignSlots(slots)
    }

    setDesignBusy(false)
    setDesignPhase('candidates')
    if (failures.length > 0) toast.error(`有 ${failures.length} 条失败：${failures[0]!}`)
  }

  /** 试听/暂停：点另一条会先暂停上一条，永远只有一条在播 */
  const playDesign = (candidate: DesignCandidateRow): void => {
    const el = designAudio.current.get(candidate.id)
    if (!el) return
    if (!el.paused) {
      el.pause()
      setPlayingDesignId(null)
      return
    }
    designAudio.current.forEach((other, id) => {
      if (id !== candidate.id && !other.paused) other.pause()
    })
    setPlayingDesignId(candidate.id)
    void el.play().catch(() => {
      setPlayingDesignId(null)
      toast.warn('试听音频读不到（可能已被清理）')
    })
  }

  /** 停止并回到开头，不用等放完 */
  const stopDesign = (candidate: DesignCandidateRow): void => {
    const el = designAudio.current.get(candidate.id)
    if (!el) return
    el.pause()
    el.currentTime = 0
    setPlayingDesignId(null)
  }

  const adoptDesign = async (candidate: DesignCandidateRow): Promise<void> => {
    if (!projectPath || designBusy) return
    const duration = designDurations[candidate.id]
    if (duration === undefined) {
      toast.warn(designUnreadable[candidate.id] ? '这条候选读不到音频，测不了时长；丢弃后重试' : '还在读时长，稍等一下')
      return
    }
    if (!adoptableSec(duration)) {
      toast.warn(`候选时长 ${duration}s 需在 2–15s 之间，换一条或重新生成`)
      return
    }
    setDesignBusy(true)
    const r = await window.dc.voice.designAdopt({ projectPath, candidateId: candidate.id, durationSec: duration })
    setDesignBusy(false)
    if (r.ok) {
      toast.ok(`已采用 ${candidate.characterId} 的 ${duration}s 参考音`)
      designToken.current++
      stopDesignAudio()
      setDesignFor(null)
      setDesignPhase('idle')
      await load()
    } else {
      toast.error(designErrorText(r.error))
    }
  }

  const discardDesign = async (candidate: DesignCandidateRow): Promise<void> => {
    if (!projectPath) return
    setDesignBusy(true)
    const r = await window.dc.voice.designDiscard({ projectPath, candidateId: candidate.id })
    setDesignBusy(false)
    if (r.ok) {
      designAudio.current.get(candidate.id)?.pause()
      designAudio.current.delete(candidate.id)
      setDesignCandidates((prev) => prev.filter((item) => item.id !== candidate.id))
      toast.info('已丢弃这条候选')
    } else {
      toast.error(designErrorText(r.error))
    }
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>音色</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <>
      <section className="panel">
        <div className="page-head">
          <div>
            <h2>角色音色</h2>
            <p className="subtitle" style={{ marginTop: 4, fontSize: 12 }}>
              样本建议 10s；8–15s 有效，&lt;8s 或 &gt;15s 视为无效（标红）不参与分配；H3 一次最多 3 条、合计 ≤15s。{AUDIO_RULES.join('')}
            </p>
          </div>
        </div>

        <div className="wall-head toolbar-sticky">
          <Chips
            value={filter}
            options={VOICE_FILTERS}
            onChange={setFilter}
          />
          <Input
            placeholder="搜角色名"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 160, flex: 'none', minWidth: 120 }}
          />
          <span className="wall-summary num">
            {stats.total} 个角色 · 有效 {stats.ok} · 无效 {stats.invalid} · 未绑 {stats.none} · NPC {stats.npc}
          </span>
        </div>

        {cards.length === 0 ? (
          <EmptyState title="还没有角色" hint="先在「剧本」页做结构化抽取，角色名与说话人会自动同步到这里。" />
        ) : filtered.length === 0 ? (
          <EmptyState title="当前筛选下没有角色" hint="换个筛选，或清空搜索。" />
        ) : (
          <div className="voice-grid">
            {filtered.map((card) => (
              <VoiceCardTile
                key={card.name}
                card={card}
                busy={busy}
                onPreview={preview}
                onDesign={() => void openDesign(card.name)}
                onReplace={() => openReplace(card.name)}
                onRemove={(id) => void remove(id)}
                registerAudio={(id, el) => {
                  audioRefs.current[id] = el
                }}
              />
            ))}
          </div>
        )}
      </section>

      <details className="panel details-panel">
        <summary>
          音频分配核算
          <span className="details-count num">{alloc.length ? `${alloc.length} 段` : '点开计算'}</span>
        </summary>
        <div className="row">
          <Select value={target} onChange={(e) => setTarget(e.target.value as 'h3' | 'seedance-2.0' | 'seedance-2.5')}>
            <option value="h3">H3（≤3 条 / 15s）</option>
            <option value="seedance-2.0">Seedance 2.0（≤3 条 / 15s，不能仅音频）</option>
            <option value="seedance-2.5">Seedance 2.5（≤10 条 / 30s）</option>
          </Select>
          <Button type="button" variant="ghost" onClick={() => void allocate()} disabled={busy}>
            计算本片音频分配
          </Button>
          <Button type="button" variant="ghost" onClick={() => void exportAudio()} disabled={busy}>
            导出配音轨与试听清单
          </Button>
          <span className="muted small">只有主角给主角、只有配角给配角、同段只给主角；NPC 不参与</span>
        </div>
        {alloc.length ? (
          <table className="table">
            <thead>
              <tr>
                <th>段</th>
                <th>说话人</th>
                <th>分配</th>
                <th>合计</th>
                <th>缺口</th>
                <th>校验</th>
              </tr>
            </thead>
            <tbody>
              {alloc.map((a) => (
                <tr key={a.segmentNo}>
                  <td>{a.segmentNo}</td>
                  <td>{a.speakers.join('、') || '—'}</td>
                  <td>{a.clips.map((c) => `${c.character} ${c.durationSec}s`).join(' + ') || '—'}</td>
                  <td>{a.totalSec}s</td>
                  <td className={a.missing.length ? 'issue-warn' : 'muted'}>{a.missing.join('、') || '无'}</td>
                  <td className={a.valid ? 'muted' : 'issue-warn'}>{a.valid ? '通过' : a.problem}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">还没算过：点「计算本片音频分配」逐段核对 8–15s 有效样本够不够。</p>
        )}
      </details>

      <Drawer
        open={replaceFor !== null}
        title={replaceFor ? `替换 ${replaceFor} 的音色` : ''}
        onClose={() => setReplaceFor(null)}
        footer={
          <>
            <Button type="button" variant="primary" onClick={() => void add()} disabled={busy || !sourcePath.trim()}>
              绑定样本
            </Button>
            <Button type="button" variant="ghost" onClick={() => setReplaceFor(null)}>
              取消
            </Button>
          </>
        }
      >
        <div>
          <div className="section-title">音频文件</div>
          <div
            className="file-pick"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault()
              const f = e.dataTransfer.files[0] as (File & { path?: string }) | undefined
              if (f?.path) setSourcePath(f.path)
              else toast.warn('请用「选择文件」导入')
            }}
          >
            <span className={sourcePath ? 'file-pick-name' : 'file-pick-name empty'}>
              {sourcePath ? sourcePath.split(/[\\/]/).pop() : '拖入音频，或选择文件'}
            </span>
            <Button
              type="button"
              variant="ghost"
              onClick={async () => {
                const r = await window.dc.voice.pick({ multiple: false })
                if (r.ok && r.data[0]) setSourcePath(r.data[0])
                else if (!r.ok) toast.error(`${r.error.code}: ${r.error.message}`)
              }}
            >
              选择文件
            </Button>
          </div>
        </div>
        <div className="drawer-section">
          <div className="section-title">时长与角色</div>
          <div className="row row-tight">
            <Select value={String(duration)} onChange={(e) => setDuration(Number(e.target.value))}>
              <option value="10">10s（推荐，8–15s 均有效）</option>
            </Select>
            <label className="muted">
              <input type="checkbox" checked={isLead} onChange={(e) => setIsLead(e.target.checked)} /> 主角
            </label>
          </div>
          {duration < 8 ? <p className="issue-warn">不足 8s 的样本无效，不参与分配。</p> : null}
        </div>
        <div className="replace-ai drawer-section">
          <div className="section-title">AI 生成音色</div>
          <div className="replace-ai-row">
            <Button type="button" onClick={() => void generateReplaceOne()} disabled={replaceAi.busy}>
              {replaceAi.busy ? '生成中…' : '生成 1 条并替换'}
            </Button>
            {replaceAi.note ? <span className="muted small">{replaceAi.note}</span> : null}
          </div>
          {replaceAi.prompt ? <p className="replace-ai-prompt">{replaceAi.prompt}</p> : null}
        </div>
      </Drawer>

      <Drawer
        open={designFor !== null}
        title={designFor ? `生成参考音 · ${designFor}` : ''}
        onClose={closeDesign}
        footer={
          designPhase === 'generating' ? (
            <Button type="button" variant="primary" disabled>
              生成中 {progressInfo.current}/{progressInfo.total}…
            </Button>
          ) : designPhase === 'candidates' ? (
            <>
              {designFailed > 0 ? (
                <Button type="button" variant="primary" onClick={() => void generateDesign(true)} disabled={designBusy}>
                  重试失败项（{designFailed}）
                </Button>
              ) : null}
              <Button type="button" variant="ghost" onClick={closeDesign} disabled={designBusy}>
                关闭
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="primary"
                onClick={() => void generateDesign(false)}
                disabled={
                  designBusy ||
                  designLimit.disabled ||
                  designPrompt.trim().length < 20 ||
                  designPreview.trim().length < 10
                }
              >
                生成 3 个候选
              </Button>
              <Button type="button" variant="ghost" onClick={closeDesign}>
                取消
              </Button>
            </>
          )
        }
      >
        <div className="design-form">
          <div>
            <div className="section-title">音色描述</div>
            <textarea
              className="prompt-editor"
              rows={4}
              maxLength={300}
              aria-label="音色描述"
              value={designPrompt}
              disabled={designPhase === 'generating'}
              onChange={(e) => setDesignPrompt(e.target.value)}
              placeholder="年龄感 + 音高 + 音色 + 共鸣 + 咬字 + 语速"
            />
            <p className="inline-note">{designPrompt.trim().length}/300 字</p>
          </div>
          <div className="drawer-section">
            <div className="section-title">试听文本</div>
            <textarea
              className="prompt-editor"
              rows={3}
              maxLength={120}
              aria-label="试听文本"
              value={designPreview}
              disabled={designPhase === 'generating'}
              onChange={(e) => setDesignPreview(e.target.value)}
              placeholder="10–63 字，第一人称自述更稳"
            />
            <p className={designLimit.warn ? 'issue-warn num' : 'inline-note num'}>
              预计 {designLimit.sec}s（{designLimit.chars} 字 / 4.2）
              {designLimit.reason ? ` · ${designLimit.reason}` : ''}
            </p>
          </div>
          {designSource === 'template' ? <p className="inline-note">已按角色卡预填，可直接改。</p> : null}
          {designError ? <p className="inline-error">{designError}</p> : null}
        </div>

        {designPhase !== 'edit' ? (
          <div className="design-candidates drawer-section">
            <div className="section-title">
              候选 {designCandidates.length}/{designSlots.length || 3}
              {designPhase === 'generating' ? ` · 正在生成 ${progressInfo.current}/${progressInfo.total}…` : ''}
            </div>
            {designSlots
              .filter((slot) => slot.status === 'failed')
              .map((slot) => (
                <p key={slot.index} className="issue-warn">
                  失败：{slot.error}
                </p>
              ))}
            {designCandidates.map((candidate, index) => {
              const measured = designDurations[candidate.id]
              const unreadable = designUnreadable[candidate.id] === true
              return (
                <div className="design-candidate" key={candidate.id}>
                  <div className="design-cand-head">
                    <strong>候选 {index + 1}</strong>
                    <span className={unreadable ? 'issue-warn' : 'inline-note'}>
                      {measured !== undefined ? `${measured}s` : unreadable ? '读不到音频' : '测时长…'}
                    </span>
                    {measured !== undefined && !adoptableSec(measured) ? <Tag tone="danger">超出 2–15s</Tag> : null}
                  </div>
                  <Waveform bars={waveHeights(`design-${candidate.id}`)} ariaLabel={`候选 ${index + 1} 波形（占位）`} />
                  <div className="design-cand-actions">
                    <Button type="button" variant="ghost" onClick={() => playDesign(candidate)} disabled={designBusy}>
                      {playingDesignId === candidate.id ? '暂停' : '试听'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => stopDesign(candidate)}
                      disabled={designBusy || playingDesignId !== candidate.id}
                    >
                      停止
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() => void adoptDesign(candidate)}
                      disabled={designBusy || !adoptableSec(measured)}
                    >
                      采用
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => void discardDesign(candidate)}
                      disabled={designBusy}
                    >
                      丢弃
                    </Button>
                  </div>
                </div>
              )
            })}
            {designPhase === 'candidates' && designCandidates.length === 0 ? (
              <p className="inline-note">还没有候选：点下面「重试失败项」再试一次。</p>
            ) : null}
            <p className="inline-note">候选保留 7 天，过期自动清理；采用后写进角色卡音色。</p>
          </div>
        ) : null}
      </Drawer>
    </>
  )
}

function VoiceCardTile({
  card,
  busy,
  onPreview,
  onDesign,
  onReplace,
  onRemove,
  registerAudio
}: {
  card: VoiceCard
  busy: boolean
  onPreview: (id: string) => void
  onDesign: () => void
  onReplace: () => void
  onRemove: (id: string) => void
  registerAudio: (id: string, el: HTMLAudioElement | null) => void
}): React.JSX.Element {
  const invalid = !card.valid && card.samples.length > 0
  const cls = ['voice-card', card.npc ? 'is-npc' : '', invalid ? 'is-invalid' : ''].filter(Boolean).join(' ')
  return (
    <div className={cls}>
      <div className="voice-head">
        <strong className="voice-name" title={card.name}>
          {card.name}
        </strong>
        <span className={`role r-${card.importance}`}>{IMPORTANCE_LABEL[card.importance]}</span>
        <span className={TONES[card.badge.tone]}>{card.badge.text}</span>
      </div>

      <Waveform bars={waveHeights(card.name)} tone={waveTone(card)} ariaLabel={`${card.name} 音色波形`} />

      <div className="voice-samples">
        {card.samples.length === 0 ? (
          <p className="inline-note">还没有样本；点「生成参考音」按角色卡生成一条试听参考音。</p>
        ) : (
          card.samples.map((s) => {
            const bad = !sampleValid(s.durationSec)
            return (
              <div key={s.id} className={bad ? 'voice-sample bad' : 'voice-sample'}>
                <span className="dur" title="样本时长">
                  {s.durationSec}s
                </span>
                <audio
                  ref={(el) => registerAudio(s.id, el)}
                  src={mediaUrl(s.path)}
                  preload="none"
                  controls
                  onError={() => toast.warn(`读不到样本文件：${s.path}`)}
                />
                <Button type="button" variant="ghost" onClick={() => onPreview(s.id)} disabled={busy}>
                  试听
                </Button>
                <Button type="button" variant="ghost" onClick={() => onRemove(s.id)} disabled={busy}>
                  解绑
                </Button>
                {bad ? <Tag tone="danger">无效</Tag> : null}
              </div>
            )
          })
        )}
      </div>

      {card.npc ? <p className="inline-note">NPC 不参与分配，只做记录。</p> : null}

      <div className="voice-foot">
        {card.samples.length === 0 ? (
          <Button type="button" variant="primary" onClick={onDesign} disabled={busy}>
            生成参考音
          </Button>
        ) : (
          <Button type="button" variant="ghost" onClick={onReplace} disabled={busy}>
            替换
          </Button>
        )}
        <span className="inline-note">
          {card.npc ? '11s 也无效（NPC）' : card.samples.length === 0 ? '按角色卡生成' : '≥8s 有效'}
        </span>
      </div>
    </div>
  )
}
