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
import { buildVoiceCards, filterVoiceCards, IMPORTANCE_LABEL, voiceSummary, waveHeights, waveTone } from './voiceWall'
import type { VoiceCard, VoiceSampleLike } from './voiceWall'

interface VoiceRow {
  id: string
  character: string
  samplePath: string | null
  durationSec: number | null
  isLead: boolean
  priority: number
  notes: string | null
}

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
  { key: 'ok', label: '有效 10s' },
  { key: 'invalid', label: '无效样本' },
  { key: 'none', label: '未绑' },
  { key: 'npc', label: 'NPC' }
]

const TONES: Record<'ok' | 'none' | 'bad', string> = { ok: 'tag tag-ok', none: 'tag', bad: 'tag tag-danger' }

export function VoicePage({ project }: { project: Project | null }): React.JSX.Element {
  const projectPath = project?.path ?? ''
  const [cards, setCards] = useState<VoiceCard[]>([])
  const [filter, setFilter] = useState<VoiceFilter>('all')
  const [query, setQuery] = useState('')
  const [replaceFor, setReplaceFor] = useState<string | null>(null)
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
        duration >= 10
          ? `已绑定 ${replaceFor} ${duration}s 样本`
          : `已绑定 ${replaceFor} ${duration}s 样本（不足 10s，视为无效）`
      )
      setReplaceFor(null)
      setSourcePath('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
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
        <h2>角色音色</h2>
        <p className="subtitle">
          样本统一 10s；&lt;10s 视为无效（标红），不参与分配；H3 一次最多 3 条、合计 ≤15s。{AUDIO_RULES.join('')}
        </p>

        <div className="wall-head">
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
          <span className="wall-summary">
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
        <summary>音频分配核算（{alloc.length ? `${alloc.length} 段` : '点开计算'}）</summary>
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
          <p className="muted">还没算过：点「计算本片音频分配」逐段核对 10s 样本够不够。</p>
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
        <div>
          <div className="section-title">时长与角色</div>
          <div className="row row-tight">
            <Select value={String(duration)} onChange={(e) => setDuration(Number(e.target.value))}>
              <option value="10">10s（唯一有效口径）</option>
            </Select>
            <label className="muted">
              <input type="checkbox" checked={isLead} onChange={(e) => setIsLead(e.target.checked)} /> 主角
            </label>
          </div>
          {duration < 10 ? <p className="issue-warn">不足 10s 的样本无效，不参与分配。</p> : null}
        </div>
      </Drawer>
    </>
  )
}

function VoiceCardTile({
  card,
  busy,
  onPreview,
  onReplace,
  onRemove,
  registerAudio
}: {
  card: VoiceCard
  busy: boolean
  onPreview: (id: string) => void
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
          <p className="inline-note">还没有样本；点「替换」绑一条 10s 参考音频。</p>
        ) : (
          card.samples.map((s) => {
            const bad = s.durationSec < 10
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
        <Button type="button" variant="ghost" onClick={onReplace} disabled={busy}>
          替换
        </Button>
        <span className="inline-note">{card.npc ? '11s 也无效（NPC）' : '10s 或没有'}</span>
      </div>
    </div>
  )
}
