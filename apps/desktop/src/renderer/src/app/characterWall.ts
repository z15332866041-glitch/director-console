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
  /** 固定旁白条目：只给音色，不出人设图 */
  isNarrator?: boolean
  /** 旁白专用：「旁白使用主角音色」 */
  narratorUseLead?: boolean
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

/** 角色墙排序：旁白固定置顶；其余主角 → 配角 → NPC，同档按出场段数降序，再按名字。 */
export function sortCharacters(list: CharacterLike[]): CharacterLike[] {
  return [...list].sort(
    (a, b) =>
      Number(Boolean(b.isNarrator)) - Number(Boolean(a.isNarrator)) ||
      IMPORTANCE_RANK[a.importance] - IMPORTANCE_RANK[b.importance] ||
      b.stats.segments - a.stats.segments ||
      a.name.localeCompare(b.name, 'zh-Hans-CN')
  )
}

export function filterCharacters(list: CharacterLike[], filter: CharFilter, query: string): CharacterLike[] {
  const q = query.trim()
  return list.filter((c) => {
    // 旁白不是 cast 角色：只出现在「全部」，不参与主角/配角/NPC 筛选
    if (filter !== 'all' && (c.isNarrator || c.importance !== filter)) return false
    if (!q) return true
    return c.name.includes(q) || c.aliases.some((a) => a.includes(q))
  })
}

export function characterSummary(list: CharacterLike[]): { total: number; lead: number; support: number; npc: number } {
  // 主角/配角/NPC 只统计 cast 角色；旁白单列（总数仍含旁白，页面额外显示「旁白 1」）
  const cast = list.filter((c) => !c.isNarrator)
  return {
    total: list.length,
    lead: cast.filter((c) => c.importance === 'lead').length,
    support: cast.filter((c) => c.importance === 'support').length,
    npc: cast.filter((c) => c.importance === 'npc').length
  }
}

/** 音色徽标：口径是「≥8s 有效，不足就不给」；10s 为推荐值。
 * - 没有样本 → 未绑音色（灰）
 * - 最长样本 ≥ 10s → 10s 音色（绿）
 * - 只有 < 10s 的样本 → 「Ns 无效」（红）
 */
export interface VoiceBadge {
  text: string
  tone: 'ok' | 'none' | 'bad'
}

/** 徽标里的秒数：整数不带小数，非整数保留一位（9.6s / 8s）。 */
function secText(seconds: number): string {
  return Number.isInteger(seconds) ? String(seconds) : seconds.toFixed(1)
}

export function voiceBadge(samples: { durationSec: number }[]): VoiceBadge {
  if (samples.length === 0) return { text: '未绑音色', tone: 'none' }
  const validOnes = samples.map((s) => Number(s.durationSec) || 0).filter((d) => sampleValid(d))
  if (validOnes.length > 0) {
    const best = Math.max(...validOnes)
    return { text: `${secText(best)}s 音色`, tone: 'ok' }
  }
  const longest = Math.max(...samples.map((s) => Number(s.durationSec) || 0))
  if (longest <= 0) return { text: '未绑音色', tone: 'none' }
  return { text: `${secText(Math.round(longest * 10) / 10)}s 无效`, tone: 'bad' }
}

/** 有效门槛：≥8s 算有音色（建议 10s，但 8s 也接受）。 */
export const VOICE_MIN_SEC = 8
/** 推荐上传时长：仍是 10s，但 ≥8s 就有效 */
export const VOICE_RECOMMEND_SEC = 10
export const VOICE_TARGET_SEC = VOICE_RECOMMEND_SEC

export function sampleValid(durationSec: number | null | undefined): boolean {
  return typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec >= VOICE_MIN_SEC && durationSec <= 15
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
 * 旁白只给音色、不出人设图，永远不进这个批量。
 * 传入的 list 一般已经排好序（主角 → 配角 → NPC），这里保持原顺序串行生成。
 */
export function npcWithoutSheet(list: CharacterLike[], hasImage: (name: string) => boolean): CharacterLike[] {
  return list.filter((c) => !c.isNarrator && c.importance === 'npc' && !hasImage(c.name))
}
