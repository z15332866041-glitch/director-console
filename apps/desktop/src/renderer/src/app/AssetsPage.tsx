import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Project, StorySetting } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { Chips, Pager } from '../ui/wallUi'
import { isTopOverlay, nextOverlayId, popOverlay, pushOverlay, shouldHandleEscape } from '../ui/modalKeys'
import { StyleBadge, StyleDialog, useStoryStyle } from './StyleDialog'
import { mediaUrl } from '../ui/media'
import { baseName, formatBytes } from '../ui/format'
import { pageSlice } from '../ui/wall'
import { toast } from '../ui/feedback'
import {
  ASSET_FILTERS,
  assetSummary,
  buildAssetCards,
  collectUsage,
  filterAssets,
  kindLabel,
  refText,
  withAsset,
  withoutAsset
} from './assetsWall'
import type { AssetCard, AssetFilter, AssetLike, AssetUsage, SegmentRefs } from './assetsWall'
import { coverImageOf, promptSummary } from './assetPhases'
import { PhaseSection } from './PhaseSection'
import { SceneViewsSection } from './SceneViewsSection'
import { CharacterDrawer } from './CharacterDrawer'
import { AssetImagePanel } from './AssetImagePanel'
import { npcWithoutSheet, sortCharacters } from './characterWall'
import type { CharacterLike } from './characterWall'
import { useEpisode } from './EpisodeContext'

interface Gap {
  segmentNo: number
  reason: string
}

const PAGE_SIZES = [12, 24, 48]
/** 与生图适配器保持一致的单次参考图上限 */
const MAX_GEN_REFERENCES = 9

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const i = next++
      const item = items[i]
      if (item === undefined) return
      out[i] = await fn(item)
    }
  })
  await Promise.all(workers)
  return out
}

export function AssetsPage({
  project,
  initialFilter
}: {
  project: Project | null
  /** 旧地址 / 深链带的筛选：[[#/assets?filter=character]] → 人物 */
  initialFilter?: AssetFilter
}): React.JSX.Element {
  const storyStyle = useStoryStyle(project?.path ?? '')
  const projectPath = project?.path ?? ''
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const epScope = episodeId ? { episodeId } : {}
  const [assets, setAssets] = useState<AssetLike[]>([])
  const [characters, setCharacters] = useState<CharacterLike[]>([])
  const [gaps, setGaps] = useState<Gap[]>([])
  const [usage, setUsage] = useState<AssetUsage | null>(null)
  const [usageNote, setUsageNote] = useState('')
  const [filter, setFilter] = useState<AssetFilter>(initialFilter ?? 'all')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [size, setSize] = useState(24)
  const [openId, setOpenId] = useState<string | null>(null)

  const [kind, setKind] = useState('character')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [segmentNo, setSegmentNo] = useState('1')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [prompt, setPrompt] = useState('')
  const [genKind, setGenKind] = useState<'generated' | 'character' | 'scene' | 'prop'>('generated')
  const [genName, setGenName] = useState('')
  const [genRefPaths, setGenRefPaths] = useState<string[]>([])
  const [genBusy, setGenBusy] = useState(false)
  const [genResult, setGenResult] = useState<{
    assetId: string
    path: string
    references: number
    referencesUsed: string[]
  } | null>(null)
  const [bindSegment, setBindSegment] = useState('1')
  const [manifest, setManifest] = useState<{
    refs: { order: number; assetId?: string; name: string; exists: boolean; source?: string; manual?: boolean }[]
    warnings: string[]
  } | null>(null)
  const [issues, setIssues] = useState<{ level: string; code: string; message: string }[] | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkProgress, setBulkProgress] = useState<{ index: number; total: number; name: string } | null>(null)
  const [bulkSummary, setBulkSummary] = useState<{
    total: number
    generated: number
    failed: number
    skipped: number
    items: { name: string; kind: string; variant: string; status: string; message?: string }[]
  } | null>(null)

  /** 项目级故事设定：生图提示词的一部分，人物/场景阶段图共用 */
  const [storySetting, setStorySetting] = useState<StorySetting | null>(null)
  const [settingOpen, setSettingOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState(false)
  const [settingDraft, setSettingDraft] = useState<StorySetting>({})
  const [settingSaving, setSettingSaving] = useState(false)
  /** 一键生成 NPC 人设图：只挑 importance=npc 且还没图的角色 */
  const [npcRun, setNpcRun] = useState<{ total: number; done: number; failed: string[] } | null>(null)
  /** 旁白是固定角色条目（没有资产卡），用工具栏按钮保留音色与「用主角音色」开关 */
  const [narratorOpen, setNarratorOpen] = useState(false)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const [a, g, c, s] = await Promise.all([
      window.dc.asset.list({ projectPath }),
      window.dc.asset.gap({ projectPath }),
      window.dc.character.list({ projectPath }),
      window.dc.storySetting.get({ projectPath })
    ])
    if (a.ok) setAssets(a.data as unknown as AssetLike[])
    if (g.ok) setGaps(g.data)
    if (c.ok) setCharacters(c.data as unknown as CharacterLike[])
    if (s.ok) setStorySetting(s.data)
  }

  /** 段引用数：asset.list 不带 cast，只能按段拉 manifest 再汇总（只读、限并发）。
   *  manifest 会包含自动解析的角色/场景/道具图；资产页只管手动 cast，
   *  所以只统计 manual=true 的项，避免绑定/解绑把自动图写进 cast。 */
  const loadUsage = async (): Promise<void> => {
    if (!projectPath) return
    setUsageNote('统计引用中…')
    const sb = await window.dc.storyboard.get({ projectPath, ...epScope })
    if (!sb.ok) {
      setUsageNote('读不到分镜，引用数暂缺')
      return
    }
    const nos = (sb.data.segments as { no: number }[]).map((s) => s.no)
    if (nos.length === 0) {
      setUsage({ byAsset: {}, bySegment: {} })
      setUsageNote('还没有分段')
      return
    }
    const refs = await mapLimit(nos, 6, async (no) => {
      const r = await window.dc.asset.manifest({ projectPath, segmentNo: no, ...epScope })
      const list = r.ok
        ? (r.data.refs as unknown as { assetId?: string; name: string; exists: boolean; manual?: boolean }[]).filter(
            (ref) => ref.manual !== false
          )
        : []
      return { segmentNo: no, refs: list } satisfies SegmentRefs
    })
    setUsage(collectUsage(refs))
    setUsageNote(`已统计 ${nos.length} 段`)
  }

  useEffect(() => {
    void load()
  }, [projectPath])

  useEffect(() => {
    if (!projectPath) return
    setUsage(null)
    void loadUsage()
  }, [projectPath, episodeId])

  // 深链 / 旧地址：filter=character 时停在「人物」；普通 #/assets 回到全部
  useEffect(() => {
    setFilter(initialFilter ?? 'all')
    setPage(1)
  }, [initialFilter])

  // 一键生成进度：主进程逐张推送（只认资产页的 progress scope）
  useEffect(() => {
    if (!projectPath) return
    return window.dc.asset.onProgress((progress) => {
      if (progress.scope !== 'assetImages') return
      setBulkProgress({ index: progress.index, total: progress.total, name: progress.name })
    })
  }, [projectPath])

  const cards = useMemo(() => buildAssetCards(assets, usage ?? { byAsset: {}, bySegment: {} }), [assets, usage])
  const filtered = useMemo(() => filterAssets(cards, filter, query), [cards, filter, query])
  const stats = useMemo(() => assetSummary(cards), [cards])
  const visible = pageSlice(filtered, page, size)
  const openCard = cards.find((c) => c.asset.id === openId)
  const openCharacter =
    openCard && openCard.asset.kind === 'character'
      ? characters.find((row) => row.name === openCard.asset.name)
      : undefined
  const npcTargets = useMemo(
    () =>
      npcWithoutSheet(
        sortCharacters(characters),
        (characterName) =>
          (assets.find((asset) => asset.kind === 'character' && asset.name === characterName)?.images.length ?? 0) > 0
      ),
    [characters, assets]
  )
  const narrator = characters.find((row) => row.isNarrator)

  const add = async (): Promise<void> => {
    if (!projectPath) return
    if (!name.trim()) {
      toast.warn('先填资产名')
      return
    }
    setBusy(true)
    const r = await window.dc.asset.upsert({ projectPath, kind, name: name.trim() })
    setBusy(false)
    if (r.ok) {
      toast.ok('已添加资产')
      setName('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const bindAsset = async (assetId: string, toSegment: number): Promise<void> => {
    if (!projectPath) return
    if (!usage) {
      toast.warn('引用统计还在读，稍等一秒再绑定（否则会覆盖该段已有参考图）')
      return
    }
    const existing = usage.bySegment[toSegment] ?? []
    const next = withAsset(existing, assetId)
    setBusy(true)
    const r = await window.dc.asset.bind({ projectPath, ...epScope, segmentNo: toSegment, assetIds: next })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已绑定到第 ${toSegment} 段（本段参考 ${next.length} 张）`)
      void load()
      void loadUsage()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const unbindAsset = async (assetId: string, fromSegment: number): Promise<void> => {
    if (!projectPath) return
    if (!usage) {
      toast.warn('引用统计还在读，稍等一秒再解绑')
      return
    }
    const existing = usage.bySegment[fromSegment] ?? []
    const next = withoutAsset(existing, assetId)
    setBusy(true)
    const r = await window.dc.asset.bind({ projectPath, ...epScope, segmentNo: fromSegment, assetIds: next })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已从第 ${fromSegment} 段解绑（本段还剩 ${next.length} 张）`)
      void load()
      void loadUsage()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const bindMany = async (): Promise<void> => {
    if (!projectPath) return
    const no = Number(segmentNo)
    if (!Number.isFinite(no) || no <= 0) {
      toast.warn('先填正确的段号')
      return
    }
    if (!usage || selectedIds.length === 0) return
    let ids = usage.bySegment[no] ?? []
    for (const id of selectedIds) ids = withAsset(ids, id)
    setBusy(true)
    const r = await window.dc.asset.bind({ projectPath, ...epScope, segmentNo: no, assetIds: ids })
    setBusy(false)
    if (r.ok) {
      toast.ok(`第 ${no} 段现在有 ${ids.length} 张参考图`)
      setSelectedIds([])
      void load()
      void loadUsage()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const showManifest = async (): Promise<void> => {
    if (!projectPath) return
    const r = await window.dc.asset.manifest({ projectPath, ...epScope, segmentNo: Number(segmentNo) })
    if (r.ok) setManifest(r.data)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const checkConsistency = async (): Promise<void> => {
    if (!projectPath) return
    const r = await window.dc.asset.consistency({ projectPath })
    if (r.ok) setIssues(r.data.issues)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generateMissing = async (): Promise<void> => {
    if (!projectPath) return
    setBulkBusy(true)
    setBulkProgress(null)
    setBulkSummary(null)
    const r = await window.dc.asset.generateMissing({ projectPath, ...(episodeId ? { episodeId } : {}) })
    setBulkBusy(false)
    if (r.ok) {
      setBulkSummary({
        total: r.data.total,
        generated: r.data.generated,
        failed: r.data.failed,
        skipped: r.data.skipped,
        items: r.data.items
      })
      toast.ok(`一键生成完成：成功 ${r.data.generated}，失败 ${r.data.failed}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const savePrompt = async (assetId: string, promptText: string): Promise<void> => {
    if (!projectPath) return
    const r = await window.dc.asset.updatePrompt({ projectPath, assetId, prompt: promptText })
    if (r.ok) {
      toast.ok('提示词已保存')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const importGenRefs = async (): Promise<void> => {
    if (!projectPath) return
    const r = await window.dc.asset.pick({ multiple: true })
    if (!r.ok) {
      if (r.error.code !== 'VALIDATION') toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    const merged = [...genRefPaths, ...r.data]
    if (merged.length > MAX_GEN_REFERENCES) toast.warn(`最多 ${MAX_GEN_REFERENCES} 张，已保留前 ${MAX_GEN_REFERENCES} 张`)
    setGenRefPaths([...new Set(merged)].slice(0, MAX_GEN_REFERENCES))
  }

  const generate = async (): Promise<void> => {
    if (!projectPath) return
    if (!prompt.trim()) {
      toast.warn('先填生图提示词')
      return
    }
    setGenBusy(true)
    const r = await window.dc.asset.generate({
      projectPath,
      prompt: prompt.trim(),
      references: genRefPaths,
      kind: genKind,
      name: genName.trim() || undefined,
      ...(episodeId ? { episodeId } : {})
    })
    setGenBusy(false)
    if (r.ok) {
      setGenResult({
        assetId: r.data.assetId,
        path: r.data.path,
        references: r.data.references,
        referencesUsed: r.data.referencesUsed
      })
      toast.ok(`已生成：${r.data.path}（参考 ${r.data.references} 张）`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generateNpcSheets = async (): Promise<void> => {
    if (!projectPath || npcRun) return
    if (npcTargets.length === 0) {
      toast.ok('没有待生成的 NPC：NPC 都已有人设图')
      return
    }
    setNpcRun({ total: npcTargets.length, done: 0, failed: [] })
    const failed: string[] = []
    for (let i = 0; i < npcTargets.length; i++) {
      const row = npcTargets[i]!
      const r = await window.dc.character.generateViews({
        projectPath,
        name: row.name,
        variant: 'sheet',
        references: [],
        ...(episodeId ? { episodeId } : {})
      })
      if (!r.ok) failed.push(`${row.name}（${r.error.code}）`)
      setNpcRun({ total: npcTargets.length, done: i + 1, failed: [...failed] })
    }
    setNpcRun(null)
    await load()
    if (failed.length > 0) {
      toast.error(`NPC 人设图：成功 ${npcTargets.length - failed.length} / 失败 ${failed.length}：${failed.join('、')}`)
    } else {
      toast.ok(`已为 ${npcTargets.length} 个 NPC 生成人设图`)
    }
  }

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

  if (!project) {
    return (
      <section className="panel">
        <h2>资产</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <>
      <section className="panel">
        <div className="page-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <h2>资产</h2>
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
          </div>
          <StyleBadge style={storyStyle.style} onOpen={() => setStyleOpen(true)} />
        </div>

        <div className="wall-head toolbar-sticky">
          <Chips
            value={filter}
            options={ASSET_FILTERS}
            onChange={(v) => {
              setFilter(v)
              setPage(1)
              setOpenId(null)
              setNarratorOpen(false)
            }}
          />
          <Input
            placeholder="搜资产名"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
            style={{ width: 160, flex: 'none', minWidth: 120 }}
          />
          {filter === 'character' ? (
            <div className="toolbar-group">
              <Button
                type="button"
                variant="ghost"
                onClick={() => void generateNpcSheets()}
                disabled={busy || npcRun !== null || npcTargets.length === 0}
                title="只生成 importance=NPC 且还没人设图的角色，逐个串行"
              >
                {npcRun ? `生成中 ${npcRun.done}/${npcRun.total}` : '一键生成 NPC 人设图'}
              </Button>
              {narrator ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setOpenId(null)
                    setNarratorOpen(true)
                  }}
                  title="旁白音色与「用主角音色」开关"
                >
                  旁白
                </Button>
              ) : null}
            </div>
          ) : null}
          <span className="wall-summary num">
            共 {stats.total} 个资产 · 人物 {stats.characters} · 未使用 {stats.unused} · 当前筛选 {filtered.length}
            {npcRun ? ` · NPC 进度 ${npcRun.done}/${npcRun.total}` : ''}
            {npcRun && npcRun.failed.length > 0 ? ` · 失败 ${npcRun.failed.length}` : ''}
            {usageNote ? ` · ${usageNote}` : ''}
          </span>
        </div>

        <div className="row row-tight">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="character">人物</option>
            <option value="scene">场景</option>
            <option value="prop">道具</option>
            <option value="generated">生成图</option>
          </Select>
          <Input placeholder="资产名（与剧本一致）" value={name} onChange={(e) => setName(e.target.value)} style={{ maxWidth: 320 }} />
          <Button type="button" onClick={() => void add()} disabled={busy}>
            添加资产
          </Button>
          <Button type="button" variant="ghost" onClick={() => void checkConsistency()}>
            一致性检查
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void generateMissing()}
            disabled={bulkBusy}
          >
            {bulkBusy ? '生成缺失图中…' : '一键生成缺失场景/物品图'}
          </Button>
          <span className="muted small">同名重复添加会给该资产再追加一张图。</span>
        </div>

        {bulkBusy ? (
          <p className="inline-note">
            {bulkProgress
              ? `一键生成中 ${bulkProgress.index}/${bulkProgress.total}：${bulkProgress.name}`
              : '准备生成缺失场景/物品图…'}
          </p>
        ) : null}
        {bulkSummary ? (
          <div className="panel-inner">
            <h3>
              一键生成结果：成功 {bulkSummary.generated} · 失败 {bulkSummary.failed} · 跳过 {bulkSummary.skipped}
            </h3>
            {bulkSummary.failed > 0 ? (
              <ul className="issue-list">
                {bulkSummary.items
                  .filter((item) => item.status === 'failed')
                  .map((item) => (
                    <li key={item.name} className="issue-warn">
                      {item.name}（{kindLabel(item.kind)}）：{item.message ?? '生成失败'}
                    </li>
                  ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {assets.length === 0 ? (
          <EmptyState title="还没有资产" hint="先添加角色/场景参考图，再绑定到分镜段。" />
        ) : filtered.length === 0 ? (
          <EmptyState
            title="当前筛选下没有资产"
            hint="换个分组，或清空搜索。"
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
            <div className="asset-grid">
              {visible.map((card) => (
                <AssetTile
                  key={card.asset.id}
                  card={card}
                  onOpen={() => {
                    setNarratorOpen(false)
                    setOpenId(card.asset.id)
                  }}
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

      <section className="panel">
        <h2>AI 生图</h2>

        <div className="row row-tight">
          <Select
            value={genKind}
            onChange={(e) => setGenKind(e.target.value as typeof genKind)}
            aria-label="生图类型"
          >
            <option value="generated">生成图</option>
            <option value="character">角色</option>
            <option value="scene">场景</option>
            <option value="prop">物品</option>
          </Select>
          <Input
            placeholder="资产名（空=按段号自动命名）"
            value={genName}
            onChange={(e) => setGenName(e.target.value)}
            style={{ maxWidth: 240 }}
          />
        </div>

        <div className="row" style={{ alignItems: 'flex-start' }}>
          <div className="gen-field">
            <div className="section-title">参考图（{genRefPaths.length}/{MAX_GEN_REFERENCES}）</div>
            <Button type="button" variant="ghost" onClick={() => void importGenRefs()}>
              导入参考图
            </Button>
            {genRefPaths.length ? (
              <div className="ref-pick-list">
                {genRefPaths.map((p) => (
                  <span className="ref-pick on" key={p} title={p}>
                    <span className="ref-pick-name">{baseName(p)}</span>
                    <button
                      type="button"
                      onClick={() => setGenRefPaths((list) => list.filter((x) => x !== p))}
                      aria-label="移除参考图"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <div className="gen-field">
            <div className="section-title">提示词</div>
            <Input
              placeholder="生图提示词（可写 @图片1 等）"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </div>
        </div>

        <div className="row row-tight">
          <Button type="button" variant="primary" onClick={() => void generate()} disabled={genBusy}>
            {genBusy ? '生成中…' : '生成'}
          </Button>
        </div>

        {genResult ? (
          <div className="gen-result">
            <div className="gen-result-thumb">
              <img src={mediaUrl(genResult.path)} alt="生成结果" />
            </div>
            <div className="gen-result-body">
              <div className="section-title">本次结果（参考 {genResult.references} 张）</div>
              <div className="row row-tight">
                <Input value={bindSegment} onChange={(e) => setBindSegment(e.target.value)} style={{ maxWidth: 90 }} aria-label="绑定段号" />
                <Button
                  type="button"
                  onClick={() => void bindAsset(genResult.assetId, Number(bindSegment) || 1)}
                  disabled={busy || !usage}
                >
                  绑定到该段
                </Button>
                <span className="inline-note" title={genResult.path}>
                  {baseName(genResult.path)}
                </span>
              </div>
              {genResult.referencesUsed.length ? (
                <p className="inline-note" title={genResult.referencesUsed.join('\n')}>
                  参考：{genResult.referencesUsed.map((p) => baseName(p)).join('、')}
                </p>
              ) : null}
              <p className="inline-note">
                {usage ? '绑定会追加到该段已有参考图之后（最多 9 张）。' : '引用统计读取中，稍后再绑定到段。'}
              </p>
            </div>
          </div>
        ) : null}
      </section>

      <details className="panel details-panel">
        <summary>参考清单 / 缺图段（{gaps.length}）</summary>
        <h3 className="subtitle">按段批量绑定（保留旧操作）</h3>
        <div className="row">
          <Input value={segmentNo} onChange={(e) => setSegmentNo(e.target.value)} style={{ maxWidth: 90 }} aria-label="段号" />
          <Select
            multiple
            value={selectedIds}
            onChange={(e) => setSelectedIds(Array.from(e.target.selectedOptions).map((o) => o.value))}
            style={{ minWidth: 260, minHeight: 80 }}
            aria-label="选择资产"
          >
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}（{kindLabel(a.kind)}）
              </option>
            ))}
          </Select>
          <Button type="button" onClick={() => void bindMany()} disabled={busy || selectedIds.length === 0}>
            绑定 {selectedIds.length ? selectedIds.length : ''} 个到该段
          </Button>
          <Button type="button" variant="ghost" onClick={() => void showManifest()}>
            查看参考清单
          </Button>
        </div>
        {manifest ? (
          <div className="panel-inner">
            <h3>第 {segmentNo} 段参考清单</h3>
            {manifest.refs.length === 0 ? <p className="muted">本段还没有可用参考图。</p> : null}
            <ul>
              {manifest.refs.map((ref) => (
                <li key={ref.order} className={ref.exists ? '' : 'issue-warn'}>
                  @图片{ref.order} — {ref.name}
                  {ref.source ? `（${ref.source}）` : ''} {ref.exists ? '' : '（缺图）'}
                </li>
              ))}
            </ul>
            {manifest.warnings.map((w) => (
              <p key={w} className="issue-warn">
                {w}
              </p>
            ))}
          </div>
        ) : null}
        {issues ? (
          <div className="panel-inner">
            <h3>资产一致性</h3>
            {issues.length === 0 ? (
              <p className="muted">角色/场景都有对应资产。</p>
            ) : (
              <ul className="issue-list">
                {issues.map((issue, i) => (
                  <li key={i} className={`issue-${issue.level}`}>
                    [{issue.level}] {issue.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}
        {gaps.length ? (
          <div className="panel-inner">
            <h3>缺参考图的段（{gaps.length}）</h3>
            <ul className="issue-list">
              {gaps.map((gap) => (
                <li key={gap.segmentNo} className="issue-warn">
                  第 {gap.segmentNo} 段：{gap.reason}
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="muted">所有段都有可用参考图。</p>
        )}
      </details>

      {openCard ? (
        openCard.asset.kind === 'character' && openCharacter ? (
          <CharacterDrawer
            key={openCard.asset.id}
            projectPath={projectPath}
            row={openCharacter}
            asset={openCard.asset}
            projectAspect={project.aspect}
            onClose={() => setOpenId(null)}
            onChanged={load}
          />
        ) : (
          <AssetLightbox
            card={openCard}
            usage={usage}
            busy={busy}
            projectPath={projectPath}
            projectAspect={project.aspect}
            {...(episodeId ? { episodeId } : {})}
            onChanged={load}
            onClose={() => setOpenId(null)}
            onBind={(toSegment) => void bindAsset(openCard.asset.id, toSegment)}
            onUnbind={(fromSegment) => void unbindAsset(openCard.asset.id, fromSegment)}
            onSavePrompt={(promptText) => void savePrompt(openCard.asset.id, promptText)}
            phaseSection={
              openCard.asset.kind === 'character' || openCard.asset.kind === 'scene' ? (
                <>
                  {openCard.asset.kind === 'scene' ? (
                    <SceneViewsSection
                      projectPath={projectPath}
                      name={openCard.asset.name}
                      asset={openCard.asset}
                      onChanged={load}
                    />
                  ) : null}
                  <PhaseSection
                  projectPath={projectPath}
                  {...(episodeId ? { episodeId } : {})}
                  assetId={openCard.asset.id}
                  kind={openCard.asset.kind === 'character' ? 'character' : 'scene'}
                  name={openCard.asset.name}
                  phases={openCard.asset.features?.phases ?? []}
                  images={openCard.asset.images}
                  {...(openCard.asset.features?.coverPhaseId ? { coverPhaseId: openCard.asset.features.coverPhaseId } : {})}
                  onChanged={load}
                  />
                </>
              ) : undefined
            }
          />
        )
      ) : null}

      {narratorOpen && narrator ? (
        <CharacterDrawer
          key="narrator"
          projectPath={projectPath}
          row={narrator}
          asset={undefined}
          projectAspect={project.aspect}
          onClose={() => setNarratorOpen(false)}
          onChanged={load}
        />
      ) : null}

      <StyleDialog
        open={styleOpen}
        style={storyStyle.style}
        onClose={() => setStyleOpen(false)}
        onSave={async (next) => {
          const ok = await storyStyle.save(next)
          if (ok) toast.ok(`全剧风格：${next.name}`)
          return ok
        }}
      />
    </>
  )
}

function AssetTile({ card, onOpen }: { card: AssetCard; onOpen: () => void }): React.JSX.Element {
  const cover = coverImageOf(card.asset)
  const prompt = typeof card.asset.features?.['prompt'] === 'string' ? card.asset.features['prompt'] : ''
  const phaseCount = card.asset.features?.phases?.length ?? 0
  return (
    <div
      className={card.used ? 'asset-card' : 'asset-card unused'}
      role="button"
      tabIndex={0}
      data-asset-card={card.asset.name}
      data-asset-kind={card.asset.kind}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter') onOpen()
      }}
      title={cover?.path ?? '还没有图片'}
    >
      <div className="asset-thumb">
        {cover ? (
          <img src={mediaUrl(cover.path)} alt={card.asset.name} loading="lazy" />
        ) : (
          <span className="asset-ph" aria-hidden="true">
            {card.asset.name.slice(0, 1)}
          </span>
        )}
        {card.imageCount > 1 ? <span className="count">{card.imageCount}</span> : null}
        <span className={`kind-tag k-${card.asset.kind}`}>{kindLabel(card.asset.kind)}</span>
      </div>
      <div className="asset-body">
        <div className="asset-name" title={card.asset.name}>
          {card.asset.name}
        </div>
        <div className="asset-meta">
          <span className={card.used ? '' : 'is-unused'}>{refText(card.segments.length)}</span>
          <span>
            {card.imageCount ? `${card.imageCount} 图` : prompt ? '待生成' : '缺图'}
            {phaseCount > 0 ? ` · ${phaseCount} 阶段` : ''}
          </span>
        </div>
        {card.asset.kind !== 'character' && prompt ? (
          <div className="asset-prompt" title={prompt}>
            {promptSummary(prompt)}
          </div>
        ) : null}
      </div>
    </div>
  )
}

function AssetLightbox({
  card,
  usage,
  busy,
  projectPath,
  projectAspect,
  episodeId,
  onChanged,
  onClose,
  onBind,
  onUnbind,
  onSavePrompt,
  phaseSection
}: {
  card: AssetCard
  usage: AssetUsage | null
  busy: boolean
  projectPath: string
  /** 项目画幅：图片面板的比例下拉默认值 */
  projectAspect?: string | null
  episodeId?: string
  onChanged: () => void | Promise<void>
  onClose: () => void
  onBind: (segmentNo: number) => void
  onUnbind: (segmentNo: number) => void
  onSavePrompt: (prompt: string) => void
  phaseSection?: ReactNode
}): React.JSX.Element {
  const [index, setIndex] = useState(0)
  const [target, setTarget] = useState('1')
  /** 当前大图自身宽高比：预览框按它撑开，不再强行 1:1 */
  const [mediaAspect, setMediaAspect] = useState<string | null>(null)
  const initialPrompt = typeof card.asset.features?.['prompt'] === 'string' ? (card.asset.features['prompt'] as string) : ''
  const [promptDraft, setPromptDraft] = useState(initialPrompt)
  const images = card.asset.images
  const current = images[Math.min(index, Math.max(0, images.length - 1))]
  const editablePrompt = card.asset.kind === 'scene' || card.asset.kind === 'prop'

  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    const overlayId = pushOverlay(nextOverlayId('lightbox'))
    const onKey = (e: KeyboardEvent): void => {
      if (shouldHandleEscape(e) && isTopOverlay(overlayId)) {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      popOverlay(overlayId)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  return (
    <div className="lightbox-overlay" role="presentation" onClick={onClose}>
      <div
        className={phaseSection ? 'lightbox with-phases' : 'lightbox'}
        role="dialog"
        aria-modal="true"
        aria-label={`资产 ${card.asset.name}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="lightbox-media"
          style={mediaAspect ? { aspectRatio: mediaAspect } : undefined}
        >
          {current ? (
            <img
              src={mediaUrl(current.path)}
              alt={`${card.asset.name} 第 ${index + 1} 张`}
              onLoad={(e) => {
                const el = e.currentTarget
                if (el.naturalWidth > 0 && el.naturalHeight > 0) {
                  setMediaAspect(`${el.naturalWidth} / ${el.naturalHeight}`)
                }
              }}
            />
          ) : (
            <div className="lightbox-empty">这张资产还没有图片</div>
          )}
        </div>
        <div className="lightbox-side">
          <div className="lightbox-head">
            <strong>{card.asset.name}</strong>
            <span className={`kind-tag k-${card.asset.kind}`}>{kindLabel(card.asset.kind)}</span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn btn-ghost" onClick={onClose} title="Esc 关闭">
              关闭
            </button>
          </div>

          <div className="lightbox-meta">
            <span>{refText(card.segments.length)}</span>
            {current ? <span className="muted">{formatBytes(current.bytes)}</span> : null}
            {current ? <span className="muted ellipsis" title={current.path}>{baseName(current.path)}</span> : null}
          </div>

          <div className="drawer-section">
            <AssetImagePanel
              projectPath={projectPath}
              asset={card.asset}
              prompt={promptDraft}
              projectAspect={projectAspect ?? null}
              {...(episodeId ? { episodeId } : {})}
              onChanged={onChanged}
            />
          </div>

          {phaseSection ? <div className="drawer-section">{phaseSection}</div> : null}

          {images.length > 1 ? (
            <div className="drawer-section">
              <div className="lightbox-strip">
                {images.map((img, i) => (
                  <button
                    key={img.path}
                    type="button"
                    className={i === index ? 'lightbox-dot on' : 'lightbox-dot'}
                    onClick={() => setIndex(i)}
                    title={img.path}
                  >
                    <img src={mediaUrl(img.path)} alt={`${card.asset.name} 缩略图 ${i + 1}`} loading="lazy" />
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {editablePrompt ? (
            <div className="drawer-section">
              <div className="section-title">提示词</div>
              <textarea
                className="prompt-editor"
                rows={3}
                value={promptDraft}
                onChange={(e) => setPromptDraft(e.target.value)}
                aria-label="提示词"
              />
              <div className="row row-tight">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => onSavePrompt(promptDraft)}
                  disabled={busy || promptDraft.trim() === initialPrompt.trim()}
                >
                  保存提示词
                </Button>
              </div>
            </div>
          ) : null}

          <div className="drawer-section">
            <div className="section-title">绑定到段</div>
            <div className="row row-tight">
              <Input value={target} onChange={(e) => setTarget(e.target.value)} style={{ maxWidth: 80 }} aria-label="段号" />
              <Button type="button" onClick={() => onBind(Number(target) || 1)} disabled={busy}>
                绑定
              </Button>
              <span className="inline-note">追加到该段已有参考图之后（最多 9 张）</span>
            </div>
          </div>

          <div className="drawer-section">
            <div className="section-title">引用它的段（{card.segments.length}）</div>
            {card.segments.length === 0 ? (
              <p className="inline-note">还没有段引用这张资产；绑定后这里会出现解绑入口。</p>
            ) : (
              <ul className="seg-refs">
                {card.segments.map((no) => (
                  <li key={no}>
                    <span className="num">第 {no} 段</span>
                    <span className="muted num">本段共 {usage?.bySegment[no]?.length ?? 0} 张参考</span>
                    <Button type="button" variant="ghost" disabled={busy} onClick={() => onUnbind(no)}>
                      解绑
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
