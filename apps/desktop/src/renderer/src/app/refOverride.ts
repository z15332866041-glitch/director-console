/**
 * 提示词页「手动参考图」纯逻辑：选择/排序/上限/模式文案。无 DOM。
 * 手动列表非空 = 该段完全覆盖自动解析（场景 → 角色 → 道具）。
 */
import type { AssetImageLike, AssetLike, AssetPhaseLike } from './assetsWall'
import { buildPhaseForest } from './assetPhases'

export interface RefOverrideItem {
  assetId: string
  name: string
  path: string
  phaseId?: string
}

export type OverrideKind = 'character' | 'scene' | 'prop'

export const OVERRIDE_KINDS: OverrideKind[] = ['character', 'scene', 'prop']

export const OVERRIDE_KIND_LABEL: Record<OverrideKind, string> = {
  character: '人物',
  scene: '场景',
  prop: '道具'
}

export interface PickerPhase {
  phase: AssetPhaseLike
  depth: number
  images: AssetImageLike[]
}

export interface PickerAsset {
  asset: AssetLike
  /** 只保留有图的阶段，按阶段树深度优先展开 */
  phases: PickerPhase[]
  /** 没有阶段归属的图（角色设定图等） */
  loose: AssetImageLike[]
}

export interface PickerGroup {
  kind: OverrideKind
  label: string
  assets: PickerAsset[]
}

function kindOf(asset: AssetLike): OverrideKind | null {
  return asset.kind === 'character' || asset.kind === 'scene' || asset.kind === 'prop' ? asset.kind : null
}

/** 资产库按 人物 → 场景 → 道具 分组，组内按名称排；阶段树展开到图。 */
export function buildPickerGroups(assets: AssetLike[]): PickerGroup[] {
  const groups: PickerGroup[] = []
  for (const kind of OVERRIDE_KINDS) {
    const list = assets
      .filter((asset) => kindOf(asset) === kind && (asset.images?.length ?? 0) > 0)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
    if (list.length === 0) continue
    groups.push({ kind, label: OVERRIDE_KIND_LABEL[kind], assets: list.map(buildPickerAsset) })
  }
  return groups
}

export function buildPickerAsset(asset: AssetLike): PickerAsset {
  const forest = buildPhaseForest(asset.features?.phases ?? [], asset.images ?? [])
  return {
    asset,
    phases: forest.flat
      .filter((node) => node.images.length > 0)
      .map((node) => ({ phase: node.phase, depth: node.depth, images: node.images })),
    loose: forest.unassigned
  }
}

export function refItemOf(asset: AssetLike, image: AssetImageLike): RefOverrideItem {
  return {
    assetId: asset.id,
    name: asset.name,
    path: image.path,
    ...(image.phaseId ? { phaseId: image.phaseId } : {})
  }
}

export function refKey(item: { path: string }): string {
  return item.path
}

export function isSelected(list: RefOverrideItem[], item: { path: string }): boolean {
  return list.some((entry) => entry.path === item.path)
}

/** 追加到末尾；同一张图重复点不重复加；超过上限返回 full（调用方提示）。 */
export function addRef(
  list: RefOverrideItem[],
  item: RefOverrideItem,
  limit: number
): { list: RefOverrideItem[]; full: boolean } {
  if (isSelected(list, item)) return { list, full: false }
  if (list.length >= limit) return { list, full: true }
  return { list: [...list, item], full: false }
}

export function toggleRef(
  list: RefOverrideItem[],
  item: RefOverrideItem,
  limit: number
): { list: RefOverrideItem[]; full: boolean } {
  if (isSelected(list, item)) return { list: removeRef(list, item.path), full: false }
  return addRef(list, item, limit)
}

export function removeRef(list: RefOverrideItem[], key: string): RefOverrideItem[] {
  return list.filter((item) => item.path !== key)
}

/** 上移/下移一位；到边界保持原样。 */
export function moveRef(list: RefOverrideItem[], key: string, delta: -1 | 1): RefOverrideItem[] {
  const at = list.findIndex((item) => item.path === key)
  if (at < 0) return list
  const to = at + delta
  if (to < 0 || to >= list.length) return list
  const next = [...list]
  const [item] = next.splice(at, 1)
  next.splice(to, 0, item!)
  return next
}

/** 当前模式文案：自动 / 自动 + 手动补充（N 张）。 */
export function modeText(list: RefOverrideItem[]): string {
  return list.length > 0 ? `自动 + 手动补充 ${list.length} 张` : '自动'
}

/** 拖动排序：把第 from 项移到第 to 项（越界/同位返回原数组）。 */
export function reorderRef(list: RefOverrideItem[], from: number, to: number): RefOverrideItem[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list
  const next = [...list]
  const [item] = next.splice(from, 1)
  if (!item) return list
  next.splice(to, 0, item)
  return next
}

/** 手动列表里是否已有场景资产图（生成门禁要求）。 */
export function hasSceneRef(list: RefOverrideItem[], assets: AssetLike[]): boolean {
  const sceneIds = new Set(assets.filter((asset) => asset.kind === 'scene').map((asset) => asset.id))
  return list.some((item) => sceneIds.has(item.assetId))
}
