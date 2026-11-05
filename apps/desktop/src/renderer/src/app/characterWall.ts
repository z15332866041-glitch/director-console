/** 角色库角色墙的纯逻辑：筛选 / 搜索 / 汇总 / 徽标规则。 */
import type { Importance } from '../ui/roleRules'

export type CharFilter = 'all' | Importance

export interface CharacterLike {
  id: string
  name: string
  importance: Importance
  aliases: string[]
  /** 外形提示词（抽取生成 / 抽屉里手改），生成设定图时优先用它 */
  appearance?: string | null
  stats: { segments: number; shots: number; lines: number }
  samples: { id: string; path: string; durationSec: number; isLead: boolean }[]
}

export const CHAR_FILTERS: { key: CharFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'lead', label: '主角' },
  { key: 'support', label: '配角' },
  { key: 'npc', label: 'NPC' }
]

const IMPORTANCE_RANK: Record<Importance, number> = { lead: 0, support: 1, npc: 2 }

/** 角色墙排序：主角 → 配角 → NPC；同档按出场段数降序，再按名字。 */
export function sortCharacters(list: CharacterLike[]): CharacterLike[] {
  return [...list].sort(
    (a, b) =>
      IMPORTANCE_RANK[a.importance] - IMPORTANCE_RANK[b.importance] ||
      b.stats.segments - a.stats.segments ||
      a.name.localeCompare(b.name, 'zh-Hans-CN')
  )
}

export function filterCharacters(list: CharacterLike[], filter: CharFilter, query: string): CharacterLike[] {
  const q = query.trim()
  return list.filter((c) => {
    if (filter !== 'all' && c.importance !== filter) return false
    if (!q) return true
    return c.name.includes(q) || c.aliases.some((a) => a.includes(q))
  })
}

export function characterSummary(list: CharacterLike[]): { total: number; lead: number; support: number; npc: number } {
  return {
    total: list.length,
    lead: list.filter((c) => c.importance === 'lead').length,
    support: list.filter((c) => c.importance === 'support').length,
    npc: list.filter((c) => c.importance === 'npc').length
  }
}

/** 音色徽标：口径是「10s 或没有」。
 * - 没有样本 → 未绑音色（灰）
 * - 最长样本 ≥ 10s → 10s 音色（绿）
 * - 只有 < 10s 的样本 → 「Ns 无效」（红）
 */
export interface VoiceBadge {
  text: string
  tone: 'ok' | 'none' | 'bad'
}

export function voiceBadge(samples: { durationSec: number }[]): VoiceBadge {
  if (samples.length === 0) return { text: '未绑音色', tone: 'none' }
  const longest = Math.max(...samples.map((s) => Number(s.durationSec) || 0))
  if (longest >= VOICE_TARGET_SEC) return { text: `${Math.round(longest)}s 音色`, tone: 'ok' }
  if (longest <= 0) return { text: '未绑音色', tone: 'none' }
  return { text: `${Math.round(longest)}s 无效`, tone: 'bad' }
}

/** 统一 10s 口径：小于 10s 的样本在 UI 上标红并视为无效。 */
export const VOICE_TARGET_SEC = 10

export function sampleValid(durationSec: number | null | undefined): boolean {
  return typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec >= VOICE_TARGET_SEC && durationSec <= 15
}

/** 出场占比条：按段数相对本页最高值取百分比，至少 6% 让条可见。 */
export function presencePercent(segments: number, maxSegments: number): number {
  if (maxSegments <= 0 || segments <= 0) return 0
  return Math.max(6, Math.round((segments / maxSegments) * 100))
}

export function maxSegmentsOf(list: CharacterLike[]): number {
  return list.reduce((m, c) => Math.max(m, c.stats.segments), 0)
}

export function characterStateLabel(c: CharacterLike): string {
  return c.importance === 'lead' ? '主角' : c.importance === 'support' ? '配角' : 'NPC'
}

/**
 * 「一键生成 NPC 人设图」的候选：只挑重要度是 NPC、且该角色还没有人设图的角色。
 * 传入的 list 一般已经排好序（主角 → 配角 → NPC），这里保持原顺序串行生成。
 */
export function npcWithoutSheet(list: CharacterLike[], hasImage: (name: string) => boolean): CharacterLike[] {
  return list.filter((c) => c.importance === 'npc' && !hasImage(c.name))
}
