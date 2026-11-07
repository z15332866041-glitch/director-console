import { z } from 'zod'

/**
 * 角色/场景阶段树（复用 asset，不新建表）：
 * - 根阶段 parentId 为空，纯文生图；
 * - 子阶段必须以父阶段「最新图」为参考图（img2img），串行生成；
 * - 分支不合并，每个阶段只认自己的图。
 *
 * features.phases 存 Phase[]；asset.images 每项可带 phaseId 指向阶段。
 */

/** 自动抽取阶段上限（软限）：角色 9、NPC 2、场景 3。手动阶段不受限制，也不回删已有阶段。 */
export const PHASE_AUTO_LIMITS = {
  character: 9,
  npc: 2,
  scene: 3
} as const

export type PhaseLimitKind = keyof typeof PHASE_AUTO_LIMITS

/** features 里记录「每个阶段最新一张图」的字段：{ [phaseId]: 项目相对路径 } */
export const PHASE_IMAGES_FEATURE = 'phaseImages'

/** LLM 抽取返回的阶段（用 parentName 指向父阶段名，写入资产时再解析成 id）。 */
export const ScriptPhaseSchema = z.object({
  name: z.string().min(1),
  /** 本阶段相对父阶段改变的内容（外形/服装/环境），给生图用 */
  prompt: z.string(),
  /** 父阶段名；缺省表示根阶段 */
  parentName: z.string().optional(),
  /** 剧本里触发该阶段的线索/关键词，用于按段选参考图 */
  trigger: z.string().optional()
})
export type ScriptPhase = z.infer<typeof ScriptPhaseSchema>

/** 落库到 asset.features.phases 的阶段。 */
export const PhaseSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** 树内展示/生成顺序：父阶段一定排在子阶段前面 */
  order: z.number().int().nonnegative(),
  parentId: z.string().optional(),
  prompt: z.string(),
  trigger: z.string().optional()
})
export type Phase = z.infer<typeof PhaseSchema>

/** 宽松读取 features.phases：坏数据、旧数据、重复 id 都只丢弃坏项，不抛错。 */
export function parsePhases(raw: unknown): Phase[] {
  if (!Array.isArray(raw)) return []
  const out: Phase[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const parsed = PhaseSchema.safeParse(item)
    if (!parsed.success) continue
    const phase = parsed.data
    if (seen.has(phase.id)) continue
    seen.add(phase.id)
    out.push(phase)
  }
  return out
}

/** 阶段可以挂图的资产类型（道具不走阶段树）。 */
export const PHASE_ASSET_KINDS = ['character', 'scene'] as const
export type PhaseAssetKind = (typeof PHASE_ASSET_KINDS)[number]
