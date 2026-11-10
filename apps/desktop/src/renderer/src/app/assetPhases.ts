/** 资产阶段树的纯逻辑：分组、封面回退、生成阻塞判断。无 DOM。 */
import { rootPhases } from '@dc/core'
import type { AssetImageLike, AssetLike, AssetPhaseLike } from './assetsWall'

export interface PhaseNode {
  phase: AssetPhaseLike
  depth: number
  parentName?: string
  images: AssetImageLike[]
  hasImage: boolean
  children: PhaseNode[]
}

export interface PhaseForest {
  roots: PhaseNode[]
  /** 父 → 子深度优先的平铺顺序，渲染与「一键生成」共用 */
  flat: PhaseNode[]
  /** 没有 phaseId 或 phaseId 已不在树里的图（角色设定图 / 删除阶段后的遗留图） */
  unassigned: AssetImageLike[]
}

/** 某阶段最新一张图（asset.images 由旧到新追加，尾部最新）。 */
export function latestImageOfPhase(images: AssetImageLike[] | null | undefined, phaseId: string): AssetImageLike | null {
  const list = images ?? []
  for (let i = list.length - 1; i >= 0; i--) {
    const image = list[i]
    if (image && image.phaseId === phaseId) return image
  }
  return null
}

/** 按阶段树展开图片：根 → 子，深度优先；未知阶段/无阶段图落到 unassigned。 */
export function buildPhaseForest(
  phases: AssetPhaseLike[] | null | undefined,
  images: AssetImageLike[] | null | undefined
): PhaseForest {
  const list = phases ?? []
  const imageList = images ?? []
  const byId = new Map(list.map((phase) => [phase.id, phase]))
  const known = new Set(byId.keys())
  const flat: PhaseNode[] = []
  const built = new Set<string>()

  const build = (phase: AssetPhaseLike, depth: number, parentName?: string): PhaseNode => {
    built.add(phase.id)
    const own = imageList.filter((image) => image.phaseId === phase.id)
    const node: PhaseNode = {
      phase,
      depth,
      ...(parentName ? { parentName } : {}),
      images: own,
      hasImage: own.length > 0,
      children: []
    }
    flat.push(node)
    node.children = list
      .filter((child) => child.parentId === phase.id && !built.has(child.id))
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'zh-Hans-CN'))
      .map((child) => build(child, depth + 1, phase.name))
    return node
  }

  const roots = rootPhases(list).map((phase) => build(phase, 0))
  // 环/坏数据兜底：父链异常的阶段也放进树里，避免阶段在 UI 上消失
  for (const phase of list) {
    if (!flat.some((node) => node.phase.id === phase.id)) build(phase, 0, undefined)
  }

  const unassigned = imageList.filter((image) => !image.phaseId || !known.has(image.phaseId))
  return { roots, flat, unassigned }
}

/**
 * 卡片封面：手动封面阶段 → 根阶段最新图 → 第一张图。
 * 阶段图优先用该阶段最新一张，覆盖旧图。
 */
export function coverImageOf(asset: Pick<AssetLike, 'images' | 'features'>): AssetImageLike | null {
  const images = asset.images ?? []
  const phases = asset.features?.phases ?? []
  const sceneMain = images.find((img) => img.viewRole === 'main')
  if (sceneMain) return sceneMain
  const coverId = asset.features?.coverPhaseId?.trim()
  if (coverId) {
    const picked = latestImageOfPhase(images, coverId)
    if (picked) return picked
  }
  const root = rootPhases(phases)[0]
  if (root) {
    const picked = latestImageOfPhase(images, root.id)
    if (picked) return picked
  }
  return images[0] ?? null
}

/** 阶段能否生成：子阶段必须已有父阶段图；根阶段没有图也能文生图。返回中文阻塞原因。 */
export function phaseGenerationBlocker(
  phases: AssetPhaseLike[],
  phase: AssetPhaseLike,
  images: AssetImageLike[]
): string | null {
  if (!phase.parentId) return null
  const parent = phases.find((item) => item.id === phase.parentId)
  if (!parent) return '父阶段已不存在'
  if (!latestImageOfPhase(images, parent.id)) return `先生成父阶段「${parent.name}」`
  return null
}

/** 直接子阶段数：删除阶段前用它拒绝「删父留子」。 */
export function childCountOf(phases: AssetPhaseLike[], phaseId: string): number {
  return phases.filter((phase) => phase.parentId === phaseId).length
}

export interface PhaseSaveDraft {
  id: string
  name: string
  parentId?: string
  prompt: string
  trigger?: string
}

/** UI 阶段 → 保存入参（order 由主进程按树序重排）。 */
export function toPhaseDraft(phase: AssetPhaseLike): PhaseSaveDraft {
  return {
    id: phase.id,
    name: phase.name,
    ...(phase.parentId ? { parentId: phase.parentId } : {}),
    prompt: phase.prompt ?? '',
    ...(phase.trigger ? { trigger: phase.trigger } : {})
  }
}

/** 阶段树按显示顺序转保存入参。 */
export function toPhaseDrafts(phases: AssetPhaseLike[]): PhaseSaveDraft[] {
  return phases.map(toPhaseDraft)
}

/** 新建阶段：接在父阶段后面；order 只是本地占位，保存后由主进程重排。 */
export function newPhase(
  name: string,
  prompt: string,
  parentId?: string,
  trigger?: string
): AssetPhaseLike {
  return {
    id: `phase-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: name.trim(),
    order: Number.MAX_SAFE_INTEGER,
    ...(parentId ? { parentId } : {}),
    prompt: prompt.trim(),
    ...(trigger?.trim() ? { trigger: trigger.trim() } : {})
  }
}

/** 提示词摘要：单行、截断，卡片/阶段行共用。 */
export function promptSummary(prompt: string | null | undefined, max = 60): string {
  const text = (prompt ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}
