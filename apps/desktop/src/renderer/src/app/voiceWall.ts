/** 音色页音频卡的纯逻辑：角色合并、10s 口径、波形模拟。无 DOM。 */
import { VOICE_TARGET_SEC, voiceBadge } from './characterWall'
import type { VoiceBadge } from './characterWall'
import type { Importance } from '../ui/roleRules'

export interface VoiceSampleLike {
  id: string
  path: string
  durationSec: number
  isLead: boolean
}

export interface VoiceCard {
  name: string
  importance: Importance
  samples: VoiceSampleLike[]
  longest: number
  /** 有 ≥10s 且 ≤15s 的有效样本 */
  valid: boolean
  badge: VoiceBadge
  npc: boolean
}

const IMPORTANCE_RANK: Record<Importance, number> = { lead: 0, support: 1, npc: 2 }

export const IMPORTANCE_LABEL: Record<Importance, string> = { lead: '主角', support: '配角', npc: 'NPC' }

/** 角色名 → 重要度映射缺省时：有主角样本算主角，否则配角。 */
export function importanceOf(name: string, map: Record<string, Importance>, samples: VoiceSampleLike[]): Importance {
  return map[name] ?? (samples.some((s) => s.isLead) ? 'lead' : 'support')
}

export function buildVoiceCards(input: {
  names: string[]
  importance: Record<string, Importance>
  samples: Record<string, VoiceSampleLike[]>
}): VoiceCard[] {
  const seen = new Set<string>()
  const cards: VoiceCard[] = []
  for (const name of input.names) {
    if (!name || seen.has(name)) continue
    seen.add(name)
    const samples = [...(input.samples[name] ?? [])].sort(
      (a, b) => Number(b.durationSec >= VOICE_TARGET_SEC) - Number(a.durationSec >= VOICE_TARGET_SEC) || b.durationSec - a.durationSec
    )
    const longest = samples.reduce((m, s) => Math.max(m, Number(s.durationSec) || 0), 0)
    const importance = importanceOf(name, input.importance, samples)
    cards.push({
      name,
      importance,
      samples,
      longest,
      valid: longest >= VOICE_TARGET_SEC && longest <= 15,
      badge: voiceBadge(samples.map((s) => ({ durationSec: s.durationSec }))),
      npc: importance === 'npc'
    })
  }
  return cards.sort(
    (a, b) => IMPORTANCE_RANK[a.importance] - IMPORTANCE_RANK[b.importance] || a.name.localeCompare(b.name, 'zh-Hans-CN')
  )
}

export function filterVoiceCards(cards: VoiceCard[], filter: 'all' | 'ok' | 'invalid' | 'none' | 'npc', query: string): VoiceCard[] {
  const q = query.trim()
  return cards.filter((c) => {
    if (q && !c.name.includes(q)) return false
    if (filter === 'ok') return c.valid
    if (filter === 'invalid') return !c.valid && c.samples.length > 0
    if (filter === 'none') return c.samples.length === 0
    if (filter === 'npc') return c.npc
    return true
  })
}

export function voiceSummary(cards: VoiceCard[]): { total: number; ok: number; invalid: number; none: number; npc: number } {
  return {
    total: cards.length,
    ok: cards.filter((c) => c.valid).length,
    invalid: cards.filter((c) => !c.valid && c.samples.length > 0).length,
    none: cards.filter((c) => c.samples.length === 0).length,
    npc: cards.filter((c) => c.npc).length
  }
}

/** 10s 口径下该角色能否参与分配：NPC 或没有有效样本都不行。 */
export function allocatable(card: VoiceCard): boolean {
  return !card.npc && card.valid
}

function hash(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/** 模拟波形：同一个 seed 永远一样，中间高两侧低，纯粹给卡片视觉用。 */
export function waveHeights(seed: string, count = 40): number[] {
  const n = Math.max(4, Math.min(120, Math.trunc(count) || 40))
  let state = hash(seed) || 1
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    const r = (state >>> 8) / 0xffffff
    const envelope = 0.55 + 0.45 * Math.sin((Math.PI * (i + 0.5)) / n)
    out.push(Math.round((0.18 + r * 0.82) * envelope * 100) / 100)
  }
  return out
}

/** 时长徽标用的波形 tone：有效→normal，样本无效→bad，无样本/NPC→muted。 */
export function waveTone(card: VoiceCard): 'normal' | 'bad' | 'muted' {
  if (card.npc) return 'muted'
  if (card.valid) return 'normal'
  return card.samples.length > 0 ? 'bad' : 'muted'
}
