import { useEffect, useMemo, useRef, useState } from 'react'
import type { Project, StorySetting } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { confirmDialog, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import { baseName } from '../ui/format'
import { Chips, Drawer, Pager } from '../ui/wallUi'
import { pageSlice } from '../ui/wall'
import { AUDIO_RULES, IMPORTANCE_LABEL, IMPORTANCE_OPTIONS, audioBudgetOf } from '../ui/roleRules'
import {
  CHAR_FILTERS,
  characterSummary,
  filterCharacters,
  maxSegmentsOf,
  npcWithoutSheet,
  presencePercent,
  sampleValid,
  sortCharacters,
  VOICE_TARGET_SEC,
  voiceBadge
} from './characterWall'
import type { CharFilter, CharacterLike } from './characterWall'

interface AssetImage {
  path: string
  sha256: string
  bytes: number
}

interface Asset {
  id: string
  kind: string
  name: string
  status: string
  images: AssetImage[]
}

interface SegCast {
  no: number
  assetIds: string[]
}

const PAGE_SIZES = [12, 20, 40]

function roleClass(importance: CharacterLike['importance']): string {
  return importance === 'lead' ? 'r-lead' : importance === 'support' ? 'r-support' : 'r-npc'
}

function importanceHint(importance: CharacterLike['importance']): string {
  return `${IMPORTANCE_LABEL[importance]} · 音频预算 ${audioBudgetOf(importance)}`
}

export function CharacterPage({ project }: { project: Project | null }): React.JSX.Element {
  const [rows, setRows] = useState<CharacterLike[]>([])
  const [assets, setAssets] = useState<Asset[]>([])
  const [filter, setFilter] = useState<CharFilter>('all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(20)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [openName, setOpenName] = useState<string | null>(null)

  const [segCast, setSegCast] = useState<SegCast[] | null>(null)
  const [segLoading, setSegLoading] = useState(false)
  const segRequested = useRef(false)

  const [aliasDraft, setAliasDraft] = useState('')
  const [appearanceDraft, setAppearanceDraft] = useState('')
  const [voicePath, setVoicePath] = useState('')
  const [voiceDuration, setVoiceDuration] = useState(String(VOICE_TARGET_SEC))
  const [voicePanel, setVoicePanel] = useState(false)

  /** 项目级故事设定：角色库顶部一行，点击可就地编辑，保存后生图立即生效 */
  const [storySetting, setStorySetting] = useState<StorySetting | null>(null)
  const [settingOpen, setSettingOpen] = useState(false)
  const [settingDraft, setSettingDraft] = useState<StorySetting>({})
  const [settingSaving, setSettingSaving] = useState(false)

  /** 生成角色设定图（单张竖版 2:3）：生成中按钮转 loading */
  const [viewBusy, setViewBusy] = useState<'sheet' | null>(null)
  /** 一键生成 NPC 人设图的串行进度；null 表示没在跑 */
  const [npcRun, setNpcRun] = useState<{ total: number; done: number; failed: string[] } | null>(null)
  const [refPicker, setRefPicker] = useState(false)
  /** 勾选的该角色现有图（项目相对路径） */
  const [pickedRefs, setPickedRefs] = useState<string[]>([])
  /** 从本地磁盘选的参考图（绝对路径） */
  const [localRefs, setLocalRefs] = useState<string[]>([])

  const projectPath = project?.path ?? ''

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const [c, a, s] = await Promise.all([
      window.dc.character.list({ projectPath }),
      window.dc.asset.list({ projectPath }),
      window.dc.storySetting.get({ projectPath })
    ])
    if (c.ok) setRows(c.data as unknown as CharacterLike[])
    else toast.error(`${c.error.code}: ${c.error.message}`)
    if (a.ok) setAssets(a.data as unknown as Asset[])
    if (s.ok) setStorySetting(s.data)
  }

  useEffect(() => {
    void load()
  }, [projectPath])

  const sorted = useMemo(() => sortCharacters(rows), [rows])
  const filtered = useMemo(() => filterCharacters(sorted, filter, query), [sorted, filter, query])
  const summary = useMemo(() => characterSummary(rows), [rows])
  const narratorCount = useMemo(() => rows.filter((r) => r.isNarrator).length, [rows])
  const visible = pageSlice(filtered, page, size)
  const maxSegments = useMemo(() => maxSegmentsOf(rows), [rows])

  const assetOf = (character: string): Asset | undefined => assets.find((a) => a.kind === 'character' && a.name === character)
  const openRow = openName ? rows.find((r) => r.name === openName) : undefined
  const openAsset = openRow ? assetOf(openRow.name) : undefined
  const openImages = openAsset?.images ?? []
  const openRefSegs =
    segCast && openAsset ? segCast.filter((s) => s.assetIds.includes(openAsset.id)).map((s) => s.no) : []

  /** 段引用要逐段查 manifest（156 段就是 156 次本地调用），只在打开抽屉后算一次。 */
  const ensureSegCast = async (): Promise<void> => {
    if (!projectPath || segRequested.current) return
    segRequested.current = true
    setSegLoading(true)
    const sb = await window.dc.storyboard.get({ projectPath })
    if (!sb.ok) {
      setSegCast([])
      setSegLoading(false)
      return
    }
    const nos = (sb.data.segments as { no: number }[]).map((s) => s.no)
    const manifests = await Promise.all(nos.map((no) => window.dc.asset.manifest({ projectPath, segmentNo: no })))
    const out: SegCast[] = []
    manifests.forEach((m, i) => {
      const no = nos[i]
      if (!m.ok || no === undefined) return
      const refs = m.data.refs as unknown as { assetId: string }[]
      out.push({ no, assetIds: refs.map((r) => r.assetId) })
    })
    setSegCast(out)
    setSegLoading(false)
  }

  const openDrawer = (row: CharacterLike): void => {
    setOpenName(row.name)
    setAliasDraft(row.aliases.join('、'))
    setAppearanceDraft(row.appearance ?? '')
    setVoicePanel(false)
    setVoicePath('')
    setVoiceDuration(String(VOICE_TARGET_SEC))
    setRefPicker(false)
    setPickedRefs([])
    setLocalRefs([])
    setViewBusy(null)
    // 旁白没有参考图，不用算段引用
    if (!row.isNarrator) void ensureSegCast()
  }

  if (!project) return <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />

  const add = async (): Promise<void> => {
    if (!name.trim()) return
    setBusy(true)
    const r = await window.dc.character.upsert({ projectPath, name: name.trim(), importance: 'support' })
    setBusy(false)
    if (r.ok) {
      setName('')
      toast.ok('已添加角色')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const setImportance = async (row: CharacterLike, importance: CharacterLike['importance']): Promise<void> => {
    const r = await window.dc.character.setImportance({ projectPath, name: row.name, importance })
    if (r.ok) {
      toast.ok(`${row.name} → ${IMPORTANCE_LABEL[importance]}（${audioBudgetOf(importance)}）`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const bindImage = async (row: CharacterLike): Promise<void> => {
    setBusy(true)
    // 复用 asset.upsert：主进程弹选图框，图落到 资产/character/角色名-<sha8>.png
    const r = await window.dc.asset.upsert({ projectPath, kind: 'character', name: row.name })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已为「${row.name}」绑定人设图`)
      void load()
    } else if (r.error.code === 'VALIDATION' && r.error.message.includes('未选择图片')) {
      toast.warn('已取消选图')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generateSheet = async (row: CharacterLike): Promise<void> => {
    if (viewBusy || npcRun) return
    setViewBusy('sheet')
    // 勾选的现有图 + 本地选的图都是「显式参考图」，服务端会与角色默认参考图合并去重
    const r = await window.dc.character.generateViews({
      projectPath,
      name: row.name,
      variant: 'sheet',
      references: [...pickedRefs, ...localRefs]
    })
    setViewBusy(null)
    if (r.ok) {
      toast.ok(`已生成「${row.name}」角色设定图（参考 ${r.data.references} 张），已挂到人设图`)
      await load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /**
   * 一键生成 NPC 人设图：只挑 importance=npc 且还没有图的角色，逐个串行生成，
   * 单个失败不中断，最后汇总成功/失败；每个 NPC 的提示词由服务端拼自己的外观。
   */
  const generateNpcSheets = async (): Promise<void> => {
    if (npcRun || viewBusy) return
    const hasImage = (name: string): boolean => (assetOf(name)?.images.length ?? 0) > 0
    const targets = npcWithoutSheet(sorted, hasImage)
    if (targets.length === 0) {
      toast.ok('没有待生成的 NPC：NPC 都已有人设图')
      return
    }
    setNpcRun({ total: targets.length, done: 0, failed: [] })
    const failed: string[] = []
    for (let i = 0; i < targets.length; i++) {
      const row = targets[i]!
      const r = await window.dc.character.generateViews({ projectPath, name: row.name, variant: 'sheet', references: [] })
      if (!r.ok) failed.push(`${row.name}（${r.error.code}）`)
      setNpcRun({ total: targets.length, done: i + 1, failed: [...failed] })
    }
    setNpcRun(null)
    await load()
    if (failed.length > 0) {
      toast.error(`NPC 人设图：成功 ${targets.length - failed.length} / 失败 ${failed.length}：${failed.join('、')}`)
    } else {
      toast.ok(`已为 ${targets.length} 个 NPC 生成人设图`)
    }
  }

  const saveAppearance = async (row: CharacterLike): Promise<void> => {
    const r = await window.dc.character.upsert({ projectPath, name: row.name, appearance: appearanceDraft.trim() })
    if (r.ok) {
      toast.ok(`已保存「${row.name}」的外形提示词`)
      await load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const togglePickedRef = (path: string): void => {
    setPickedRefs((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]))
  }

  const pickLocalRefs = async (): Promise<void> => {
    const r = await window.dc.asset.pick({ multiple: true })
    if (r.ok) {
      if (r.data.length === 0) {
        toast.warn('已取消选图')
        return
      }
      setLocalRefs((prev) => Array.from(new Set([...prev, ...r.data])))
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const unbindRefs = async (row: CharacterLike, asset: Asset | undefined, segs: number[]): Promise<void> => {
    if (!asset || segs.length === 0) return
    const ok = await confirmDialog(
      '解绑参考图',
      `把「${row.name}」的参考图从 ${segs.length} 个段（第 ${segs.join('、')} 段）解绑？只解除段里的引用，人设图仍保留在「资产」页。`
    )
    if (!ok) return
    setBusy(true)
    let failed = 0
    for (const no of segs) {
      const current = segCast?.find((s) => s.no === no)
      const next = (current?.assetIds ?? []).filter((id) => id !== asset.id)
      const r = await window.dc.asset.bind({ projectPath, segmentNo: no, assetIds: next })
      if (!r.ok) failed++
    }
    setBusy(false)
    if (failed > 0) toast.error(`${failed} 个段解绑失败，刷新后重试`)
    else toast.ok(`已从 ${segs.length} 个段解绑「${row.name}」的参考图`)
    segRequested.current = false
    setSegCast(null)
    void ensureSegCast()
    void load()
  }

  const saveAliases = async (row: CharacterLike): Promise<void> => {
    const aliases = aliasDraft
      .split(/[、,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const r = await window.dc.character.upsert({ projectPath, name: row.name, aliases })
    if (r.ok) {
      toast.ok(`已保存「${row.name}」的别名`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const uploadVoice = async (row: CharacterLike): Promise<void> => {
    if (!voicePath.trim()) {
      toast.warn('先填音频绝对路径')
      return
    }
    const sec = Number(voiceDuration)
    if (!sampleValid(sec)) {
      toast.warn(`音色统一 ${VOICE_TARGET_SEC}s：${sec || 0}s 不足 ${VOICE_TARGET_SEC}s，视为无效`)
      return
    }
    setBusy(true)
    const r = await window.dc.voice.add({
      projectPath,
      character: row.name,
      sourcePath: voicePath.trim(),
      durationSec: sec,
      isLead: row.importance === 'lead'
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已绑定 ${row.name} 的 ${sec}s 音色`)
      setVoicePanel(false)
      setVoicePath('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const removeVoice = async (sampleId: string): Promise<void> => {
    const r = await window.dc.voice.remove({ projectPath, id: sampleId })
    if (r.ok) {
      toast.ok('已解绑该音色样本')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 旁白专用开关：打开后分配音色时回退主角的 10s 样本 */
  const setNarratorUseLead = async (row: CharacterLike, useLead: boolean): Promise<void> => {
    const r = await window.dc.character.setNarrator({ projectPath, useLead })
    if (r.ok) {
      toast.ok(useLead ? '旁白改用主角音色' : '旁白使用自己的音色')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 选音频文件：写入下面的路径输入框，绑定仍走 voice.add（项目内落盘） */
  const pickVoiceFile = async (): Promise<void> => {
    const r = await window.dc.voice.pick({ multiple: false })
    if (r.ok) {
      if (r.data[0]) setVoicePath(r.data[0])
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 音色面板：角色与旁白共用，旁白只多一个「删除」措辞 */
  const voiceSection = (row: CharacterLike): React.JSX.Element => (
    <div>
      <div className="section-title">音色样本（统一 {VOICE_TARGET_SEC}s）</div>
      {row.samples.length === 0 ? (
        row.isNarrator ? null : (
          <p className="inline-note">还没有音色样本。点底部「上传音色」，{VOICE_TARGET_SEC}s 才有效。</p>
        )
      ) : (
        <div className="samples">
          {row.samples.map((s) => {
            const valid = sampleValid(s.durationSec)
            return (
              <div key={s.id} className={valid ? 'sample' : 'sample invalid'}>
                <span className="dot" style={{ background: valid ? 'var(--ok)' : 'var(--danger)' }} />
                <audio src={mediaUrl(s.path)} controls preload="none" />
                <span className="dur">{valid ? `${s.durationSec}s` : `${s.durationSec}s 无效`}</span>
                <Button type="button" variant="ghost" onClick={() => void removeVoice(s.id)}>
                  {row.isNarrator ? '删除' : '解绑'}
                </Button>
              </div>
            )
          })}
        </div>
      )}
      {voicePanel ? (
        <div className="row">
          <Input
            placeholder="音频绝对路径（wav/mp3，建议 10s）"
            value={voicePath}
            onChange={(e) => setVoicePath(e.target.value)}
            style={{ minWidth: 180 }}
          />
          <Button type="button" variant="ghost" onClick={() => void pickVoiceFile()}>
            选择
          </Button>
          <Input
            value={voiceDuration}
            onChange={(e) => setVoiceDuration(e.target.value)}
            style={{ width: 80, flex: 'none' }}
            aria-label="音色时长（秒）"
          />
          <Button
            type="button"
            onClick={() => void uploadVoice(row)}
            disabled={busy || !voicePath.trim() || !sampleValid(Number(voiceDuration))}
          >
            {row.isNarrator ? (row.samples.length ? '替换' : '上传') : '绑定'}
          </Button>
          {!sampleValid(Number(voiceDuration)) ? (
            <span className="inline-error">不足 {VOICE_TARGET_SEC}s 无效</span>
          ) : null}
        </div>
      ) : null}
    </div>
  )

  const settingLine =
    [storySetting?.era, storySetting?.country, storySetting?.region].filter(Boolean).join(' · ') || '当代 · 中国'

  const openSettingEditor = (): void => {
    setSettingDraft({
      era: storySetting?.era ?? '',
      country: storySetting?.country ?? '',
      region: storySetting?.region ?? '',
      note: storySetting?.note ?? ''
    })
    setSettingOpen(true)
  }

  const saveStorySetting = async (): Promise<void> => {
    if (!projectPath) return
    setSettingSaving(true)
    const r = await window.dc.storySetting.set({ projectPath, setting: settingDraft })
    setSettingSaving(false)
    if (r.ok) {
      setStorySetting(r.data)
      setSettingOpen(false)
      toast.ok('已保存故事设定')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  return (
    <>
      <section className="panel">
        <div className="story-setting">
          <button type="button" className="story-setting-line" onClick={openSettingEditor}>
            设定：{settingLine}
          </button>
          {settingOpen ? (
            <div className="story-setting-pop">
              <div className="story-setting-fields">
                <Input
                  placeholder="年代"
                  value={settingDraft.era ?? ''}
                  onChange={(e) => setSettingDraft((v) => ({ ...v, era: e.target.value }))}
                />
                <Input
                  placeholder="国家"
                  value={settingDraft.country ?? ''}
                  onChange={(e) => setSettingDraft((v) => ({ ...v, country: e.target.value }))}
                />
                <Input
                  placeholder="地域"
                  value={settingDraft.region ?? ''}
                  onChange={(e) => setSettingDraft((v) => ({ ...v, region: e.target.value }))}
                />
                <Input
                  placeholder="题材（可选）"
                  value={settingDraft.note ?? ''}
                  onChange={(e) => setSettingDraft((v) => ({ ...v, note: e.target.value }))}
                />
              </div>
              <div className="story-setting-actions">
                <Button type="button" variant="ghost" onClick={() => setSettingOpen(false)} disabled={settingSaving}>
                  取消
                </Button>
                <Button type="button" variant="primary" onClick={() => void saveStorySetting()} disabled={settingSaving}>
                  {settingSaving ? '保存中…' : '保存'}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
        <div className="wall-head">
          <Chips
            value={filter}
            options={CHAR_FILTERS}
            onChange={(v) => {
              setFilter(v)
              setPage(1)
            }}
          />
          <Input
            placeholder="搜角色名 / 别名"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
            style={{ width: 200, flex: 'none', minWidth: 140 }}
          />
          <Input
            placeholder="新角色名"
            value={name}
            onChange={(e) => setName(e.target.value)}
            style={{ width: 160, flex: 'none', minWidth: 120 }}
          />
          <Button type="button" variant="ghost" onClick={() => void load()} disabled={busy}>
            从剧本补角色
          </Button>
          <Button
            type="button"
            variant="ghost"
            onClick={() => void generateNpcSheets()}
            disabled={busy || npcRun !== null || viewBusy !== null}
            title="只生成 importance=NPC 且还没人设图的角色，逐个串行"
          >
            {npcRun ? `生成中 ${npcRun.done}/${npcRun.total}` : '一键生成 NPC 人设图'}
          </Button>
          <Button type="button" variant="primary" onClick={() => void add()} disabled={busy || !name.trim()}>
            ＋ 新建角色
          </Button>
          <span className="wall-summary">
            {summary.total} 个角色 · 主角 {summary.lead} · 配角 {summary.support} · NPC {summary.npc}
            {narratorCount > 0 ? ` · 旁白 ${narratorCount}` : ''}
            {npcRun ? ` · NPC 进度 ${npcRun.done}/${npcRun.total}` : ''}
            {npcRun && npcRun.failed.length > 0 ? ` · 失败 ${npcRun.failed.length}` : ''}
          </span>
        </div>

        {rows.length === 0 ? (
          <EmptyState title="还没有角色" hint="导入剧本并抽取，或手动新建角色。" />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="没有匹配的角色"
            hint="换个重要度筛选，或清空名字/别名搜索。"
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
            <div className="wall wall-char">
              {visible.map((row) => {
                const badge = voiceBadge(row.samples)
                if (row.isNarrator) {
                  // 旁白卡片：没有人设图占位，只显示音色与出场统计
                  return (
                    <div
                      key={row.id}
                      className="card narrator"
                      onClick={() => openDrawer(row)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') openDrawer(row)
                      }}
                    >
                      <div className="body">
                        <div className="name">
                          <span className="nm">{row.name}</span>
                          <span className={`voice ${badge.tone === 'ok' ? '' : badge.tone}`.trim()}>{badge.text}</span>
                        </div>
                        <div className="stats">
                          {row.stats.segments} 段 / {row.stats.lines} 句
                        </div>
                        <div className="bar">
                          <i style={{ width: `${presencePercent(row.stats.segments, maxSegments)}%` }} />
                        </div>
                      </div>
                    </div>
                  )
                }
                const asset = assetOf(row.name)
                const images = asset?.images ?? []
                return (
                  <div
                    key={row.id}
                    className="card"
                    onClick={() => openDrawer(row)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') openDrawer(row)
                    }}
                  >
                    <div className="portrait">
                      <span className={`role ${roleClass(row.importance)}`}>{IMPORTANCE_LABEL[row.importance]}</span>
                      <span className="count">{images.length} 图</span>
                      {images[0] ? (
                        <img src={mediaUrl(images[0].path)} alt={`${row.name} 人设图`} loading="lazy" />
                      ) : (
                        <div className="ph">{row.name.slice(0, 1)}</div>
                      )}
                    </div>
                    <div className="body">
                      <div className="name">
                        <span className="nm">{row.name}</span>
                        <span className={`voice ${badge.tone === 'ok' ? '' : badge.tone}`.trim()}>{badge.text}</span>
                      </div>
                      <div className="stats">
                        {row.stats.segments} 段 / {row.stats.shots} 镜 / {row.stats.lines} 句
                      </div>
                      <div className="bar">
                        <i style={{ width: `${presencePercent(row.stats.segments, maxSegments)}%` }} />
                      </div>
                    </div>
                  </div>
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
      </section>

      <Drawer
        open={openName !== null && openRow !== undefined}
        title={openRow?.name ?? ''}
        badge={
          openRow && !openRow.isNarrator ? (
            <span className={`role ${roleClass(openRow.importance)}`} style={{ position: 'static' }}>
              {IMPORTANCE_LABEL[openRow.importance]}
            </span>
          ) : null
        }
        onClose={() => setOpenName(null)}
        footer={
          openRow ? (
            openRow.isNarrator ? (
              <Button type="button" variant="primary" onClick={() => setVoicePanel((v) => !v)}>
                {voicePanel ? '收起上传' : openRow.samples.length ? '替换样本' : '上传样本'}
              </Button>
            ) : (
              <>
                <Button type="button" variant="primary" onClick={() => void bindImage(openRow)} disabled={busy}>
                  绑定人设图
                </Button>
                <Button type="button" onClick={() => setVoicePanel((v) => !v)}>
                  上传音色
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void unbindRefs(openRow, openAsset, openRefSegs)}
                  disabled={busy || !openAsset || openRefSegs.length === 0}
                >
                  解绑段引用
                </Button>
              </>
            )
          ) : null
        }
      >
        {openRow ? (
          openRow.isNarrator ? (
            <>
              {voiceSection(openRow)}
              <div className="row row-tight">
                <label className="settings-switch">
                  <input
                    type="checkbox"
                    checked={openRow.narratorUseLead === true}
                    onChange={(e) => void setNarratorUseLead(openRow, e.target.checked)}
                    aria-label="旁白使用主角音色"
                  />
                  <span className="settings-switch-track" aria-hidden="true">
                    <span className="settings-switch-thumb" />
                  </span>
                  <span>旁白使用主角音色</span>
                </label>
              </div>
            </>
          ) : (
          <>
            <div>
              <div className="section-title">人设图（{openImages.length}）</div>
              {openImages.length === 0 ? (
                <p className="inline-note">还没有人设图；点底部「绑定人设图」选一张，同一角色可多张。</p>
              ) : (
                <div className="gallery">
                  {openImages.map((img) => (
                    <div key={img.sha256} className="g" title={img.path}>
                      <img src={mediaUrl(img.path)} alt={`${openRow.name} 人设图`} loading="lazy" />
                    </div>
                  ))}
                </div>
              )}
              <p className="inline-note" style={{ marginTop: 6 }}>
                {segLoading ? '段引用计算中…' : `被 ${openRefSegs.length} 段引用；解绑只解除段里的引用，人设图仍保留在「资产」页。`}
              </p>
            </div>

            <div>
              <div className="section-title">生成角色设定图（竖版 2:3，上特写 / 下三视图）</div>
              <div className="row row-tight">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => void generateSheet(openRow)}
                  disabled={viewBusy !== null || npcRun !== null}
                >
                  {viewBusy === 'sheet' ? '生成设定图中…' : '生成角色设定图'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setRefPicker((v) => !v)}
                  disabled={viewBusy !== null || npcRun !== null}
                >
                  附加参考图（{pickedRefs.length + localRefs.length}）
                </Button>
              </div>
              {refPicker ? (
                <div className="ref-picker">
                  {openImages.length === 0 ? (
                    <p className="inline-note">还没有人设图可勾选，可以直接从本地选图。</p>
                  ) : (
                    <div className="ref-pick-grid">
                      {openImages.map((img) => (
                        <button
                          key={img.sha256}
                          type="button"
                          className={pickedRefs.includes(img.path) ? 'ref-pick on' : 'ref-pick'}
                          onClick={() => togglePickedRef(img.path)}
                          title={img.path}
                        >
                          <img src={mediaUrl(img.path)} alt={`${openRow.name} 参考图`} loading="lazy" />
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="row row-tight">
                    <Button type="button" variant="ghost" onClick={() => void pickLocalRefs()}>
                      从本地选图
                    </Button>
                    {pickedRefs.length + localRefs.length > 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => {
                          setPickedRefs([])
                          setLocalRefs([])
                        }}
                      >
                        清空选择
                      </Button>
                    ) : null}
                  </div>
                  {localRefs.length ? (
                    <ul className="ref-pick-list">
                      {localRefs.map((file) => (
                        <li key={file}>
                          <span className="ellipsis" title={file}>
                            {baseName(file)}
                          </span>
                          <Button type="button" variant="ghost" onClick={() => setLocalRefs((prev) => prev.filter((p) => p !== file))}>
                            移除
                          </Button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}
            </div>

            {voiceSection(openRow)}

            <dl className="kv">
              <dt>重要度</dt>
              <dd>
                <Select
                  value={openRow.importance}
                  onChange={(e) => void setImportance(openRow, e.target.value as CharacterLike['importance'])}
                  aria-label="重要度"
                >
                  {IMPORTANCE_OPTIONS.map((k) => (
                    <option key={k} value={k}>
                      {IMPORTANCE_LABEL[k]}
                    </option>
                  ))}
                </Select>
                <div className="inline-note" style={{ marginTop: 4 }}>
                  {importanceHint(openRow.importance)}
                </div>
              </dd>
              <dt>出场</dt>
              <dd>
                {openRow.stats.segments} 段 / {openRow.stats.shots} 镜 / {openRow.stats.lines} 句
              </dd>
              <dt>外形提示词</dt>
              <dd>
                <textarea
                  className="prompt-editor"
                  rows={3}
                  value={appearanceDraft}
                  onChange={(e) => setAppearanceDraft(e.target.value)}
                  placeholder="剧本抽取生成，可手动修改；生成角色设定图时优先使用这段外形"
                  aria-label="外形提示词"
                />
                <div className="row row-tight">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => void saveAppearance(openRow)}
                    disabled={busy || appearanceDraft.trim() === (openRow.appearance ?? '')}
                  >
                    保存外形提示词
                  </Button>
                  <span className="inline-note">{appearanceDraft.trim().length} 字</span>
                </div>
                <div className="inline-note" style={{ marginTop: 4 }}>
                  不填则用模板默认描述；填写后会拼进设定图提示词（主角 40–80 字 / 配角 25–50 字 / NPC 15–30 字且要有区分度）。
                </div>
              </dd>
              <dt>别名</dt>
              <dd>
                <Input
                  value={aliasDraft}
                  onChange={(e) => setAliasDraft(e.target.value)}
                  placeholder="用、或逗号分隔"
                  style={{ minWidth: 140 }}
                />
                <div className="row row-tight">
                  <Button type="button" variant="ghost" onClick={() => void saveAliases(openRow)}>
                    保存别名
                  </Button>
                </div>
              </dd>
            </dl>
            <p className="inline-note">{AUDIO_RULES.join('')}</p>
          </>
          )
        ) : null}
      </Drawer>
    </>
  )
}
