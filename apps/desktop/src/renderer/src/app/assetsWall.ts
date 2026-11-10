/** 资产画廊的纯逻辑：段引用统计、分组筛选、绑定/解绑时的 id 合并。无 DOM。 */

export interface AssetImageLike {
  /** 场景四视图角色：main / reverse / top / oblique */
  viewRole?: string
  path: string
  sha256?: string
  bytes?: number
  /** 阶段图归属；角色设定图 / 普通资产图没有 */
  phaseId?: string
}

/** asset.features.phases 的一项（阶段树） */
export interface AssetPhaseLike {
  id: string
  name: string
  order: number
  parentId?: string
  prompt: string
  trigger?: string
}

export interface AssetFeatures {
  /** 场景/道具提示词、夜图变体信息等 */
  prompt?: string
  phases?: AssetPhaseLike[]
  /** 每个阶段最新一张图：{ [phaseId]: 项目相对路径 } */
  phaseImages?: Record<string, string>
  /** 手动封面阶段；空 = 根阶段图 */
  coverPhaseId?: string
  [key: string]: unknown
}

export interface AssetLike {
  id: string
  kind: string
  name: string
  status: string
  images: AssetImageLike[]
  /** 场景/道具提示词、夜图变体信息等（旧数据可能没有） */
  features?: AssetFeatures
}

/** manifest 运行时会带 assetId（共享声明里没列），这里按运行时形状取。 */
export interface ManifestRefLike {
  assetId?: string
  name: string
  exists: boolean
}

export interface SegmentRefs {
  segmentNo: number
  refs: ManifestRefLike[]
}

export type AssetFilter = 'all' | 'character' | 'scene' | 'prop' | 'generated'

export const ASSET_FILTERS: { key: AssetFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'character', label: '人物' },
  { key: 'scene', label: '场景' },
  { key: 'prop', label: '道具' },
  { key: 'generated', label: '生成图' }
]

export const KIND_LABEL: Record<string, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  generated: '生成图'
}

const KIND_RANK: Record<string, number> = { character: 0, scene: 1, prop: 2, generated: 3 }

export function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind
}

export interface AssetUsage {
  /** assetId → 引用它的段号（升序） */
  byAsset: Record<string, number[]>
  /** 段号 → 该段的资产 id（按参考图顺序），绑定/解绑时要整体回写 */
  bySegment: Record<number, string[]>
}

export function collectUsage(list: SegmentRefs[]): AssetUsage {
  const byAsset: Record<string, number[]> = {}
  const bySegment: Record<number, string[]> = {}
  for (const seg of list) {
    const ids: string[] = []
    for (const ref of seg.refs) {
      if (!ref.assetId) continue
      ids.push(ref.assetId)
      const arr = byAsset[ref.assetId] ?? []
      if (!arr.includes(seg.segmentNo)) arr.push(seg.segmentNo)
      byAsset[ref.assetId] = arr
    }
    bySegment[seg.segmentNo] = ids
  }
  for (const key of Object.keys(byAsset)) byAsset[key]?.sort((a, b) => a - b)
  return { byAsset, bySegment }
}

export interface AssetCard {
  asset: AssetLike
  segments: number[]
  used: boolean
  imageCount: number
}

/** 卡片按 角色 → 场景 → 道具 → 生成图，同组按名称排；未使用的排在组内后面。 */
export function buildAssetCards(assets: AssetLike[], usage: AssetUsage): AssetCard[] {
  return assets
    .map((asset) => {
      const segments = usage.byAsset[asset.id] ?? []
      return { asset, segments, used: segments.length > 0, imageCount: asset.images.length }
    })
    .sort(
      (a, b) =>
        (KIND_RANK[a.asset.kind] ?? 9) - (KIND_RANK[b.asset.kind] ?? 9) ||
        Number(b.used) - Number(a.used) ||
        a.asset.name.localeCompare(b.asset.name, 'zh-Hans-CN')
    )
}

export function filterAssets(cards: AssetCard[], filter: AssetFilter, query: string): AssetCard[] {
  const q = query.trim()
  return cards.filter((c) => {
    if (filter !== 'all' && c.asset.kind !== filter) return false
    if (q && !c.asset.name.includes(q)) return false
    return true
  })
}

export function assetSummary(cards: AssetCard[]): { total: number; unused: number; characters: number; scenes: number; props: number } {
  return {
    total: cards.length,
    unused: cards.filter((c) => !c.used).length,
    characters: cards.filter((c) => c.asset.kind === 'character').length,
    scenes: cards.filter((c) => c.asset.kind === 'scene').length,
    props: cards.filter((c) => c.asset.kind === 'prop').length
  }
}

/** 绑定：把资产追加到该段已有参考图后面（去重，最多 9 张，与后端上限一致）。 */
export function withAsset(ids: string[], assetId: string, limit = 9): string[] {
  const next = ids.includes(assetId) ? [...ids] : [...ids, assetId]
  return next.slice(0, limit)
}

export function withoutAsset(ids: string[], assetId: string): string[] {
  return ids.filter((id) => id !== assetId)
}

/** 段引用数文案：0 → 未使用。 */
export function refText(count: number): string {
  if (count <= 0) return '未使用'
  return `${count} 段引用`
}
