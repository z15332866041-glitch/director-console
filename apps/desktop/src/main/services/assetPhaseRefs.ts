import { parsePhases } from '@dc/contracts'
import type { Phase } from '@dc/contracts'
import { matchPhaseByTrigger, rootPhases } from '@dc/core'

/** asset.images 里与阶段有关的最小字段（旧数据没有 phaseId）。 */
export interface PhaseImageLike {
  path: string
  phaseId?: string
}

export type PhaseImageReason = 'hint' | 'trigger' | 'root' | 'latest' | 'none'

export interface PhaseImagePick<T extends PhaseImageLike> {
  image: T
  phase: Phase | null
  /** hint=手动指定；trigger=命中触发词；root=根阶段；latest=无阶段/阶段无图时回退最新图 */
  reason: PhaseImageReason
}

export interface PhaseImagePickResult<T extends PhaseImageLike> {
  pick: PhaseImagePick<T> | null
  warnings: string[]
}

/** features.phases 的宽松读取（坏数据只丢坏项）。 */
export function readAssetPhases(features: Record<string, unknown> | null | undefined): Phase[] {
  return parsePhases(features?.['phases'])
}

/** 某阶段自己最新的一张图（由旧到新追加在 asset.images 尾部）。 */
export function latestPhaseImage<T extends PhaseImageLike>(images: T[] | null | undefined, phaseId: string): T | null {
  const list = images ?? []
  for (let i = list.length - 1; i >= 0; i--) {
    const image = list[i]
    if (image && image.phaseId === phaseId) return image
  }
  return null
}

/** 阶段名后缀：只有非根阶段才拼「·阶段名」，根阶段保持角色/场景本名。 */
export function phaseLabelSuffix(phase: Phase | null | undefined): string {
  return phase && phase.parentId ? `·${phase.name}` : ''
}

/**
 * 按阶段选参考图（角色/场景共用）：
 * 1. 手动 phase 指定（phaseHints）优先；
 * 2. 段提示词/台词命中阶段 trigger → 用该阶段图；
 * 3. 根阶段图；
 * 4. 都没有（无阶段 / 阶段都还没图）→ 保持旧行为用最新图，避免把生成卡死。
 */
export function pickPhaseImage<T extends PhaseImageLike>(
  images: T[] | null | undefined,
  phases: Phase[],
  options: { text?: string; hintPhaseId?: string } = {}
): PhaseImagePickResult<T> {
  const list = images ?? []
  const warnings: string[] = []
  const hintId = options.hintPhaseId?.trim()
  if (list.length === 0) return { pick: null, warnings }
  if (phases.length === 0) {
    if (hintId) warnings.push(`手动指定的阶段不属于该资产（该资产还没有阶段）：${hintId}`)
    return { pick: { image: list[list.length - 1]!, phase: null, reason: 'latest' }, warnings }
  }

  const byId = new Map(phases.map((phase) => [phase.id, phase]))
  if (hintId) {
    const hinted = byId.get(hintId)
    if (!hinted) {
      warnings.push(`手动指定的阶段不存在：${hintId}，已自动回退`)
    } else {
      const image = latestPhaseImage(list, hinted.id)
      if (image) return { pick: { image, phase: hinted, reason: 'hint' }, warnings }
      warnings.push(`手动指定的阶段「${hinted.name}」还没有图，已自动回退`)
    }
  }

  const matched = matchPhaseByTrigger(phases, options.text ?? '')
  if (matched) {
    const image = latestPhaseImage(list, matched.id)
    if (image) return { pick: { image, phase: matched, reason: 'trigger' }, warnings }
  }

  const root = rootPhases(phases)[0]
  if (root) {
    const image = latestPhaseImage(list, root.id)
    if (image) return { pick: { image, phase: root, reason: 'root' }, warnings }
  }

  return { pick: { image: list[list.length - 1]!, phase: null, reason: 'latest' }, warnings }
}

/** 段文本：最新提示词 + 该段所有镜头台词与画面描述（trigger 命中用）。 */
export function buildSegmentText(prompt: string, shots: { line?: string | null; visual?: string | null }[]): string {
  return [prompt, ...shots.map((shot) => [shot.line ?? '', shot.visual ?? ''].filter(Boolean).join('\n'))]
    .filter((part) => part.trim())
    .join('\n')
}
