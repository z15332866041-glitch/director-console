import { z } from 'zod'

/**
 * 段级手动参考图覆盖（segment.ref_override）：
 * - 非空 = 该段用手动列表，按数组顺序完全覆盖自动解析（场景 → 角色 → 道具）；
 * - 空/NULL = 自动，保持旧行为；
 * - phaseId 表示选的是该资产的某张阶段图（角色/场景的阶段树）。
 */
export const SegmentRefOverrideItemSchema = z.object({
  assetId: z.string().min(1),
  name: z.string(),
  /** 项目相对路径（与 asset.images[].path 一致） */
  path: z.string().min(1),
  phaseId: z.string().optional()
})
export type SegmentRefOverrideItem = z.infer<typeof SegmentRefOverrideItemSchema>

/** 宽松读取 ref_override：NULL/坏 JSON/坏项都只丢坏项，不抛错；同路径去重（保留先出现的）。 */
export function parseRefOverride(raw: unknown): SegmentRefOverrideItem[] {
  let value: unknown = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return []
    try {
      value = JSON.parse(text) as unknown
    } catch {
      return []
    }
  }
  if (!Array.isArray(value)) return []
  const out: SegmentRefOverrideItem[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const parsed = SegmentRefOverrideItemSchema.safeParse(item)
    if (!parsed.success) continue
    const ref = parsed.data
    if (seen.has(ref.path)) continue
    seen.add(ref.path)
    out.push({ assetId: ref.assetId, name: ref.name, path: ref.path, ...(ref.phaseId ? { phaseId: ref.phaseId } : {}) })
  }
  return out
}
