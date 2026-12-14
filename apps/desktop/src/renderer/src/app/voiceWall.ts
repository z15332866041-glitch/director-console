/** 音色页音频卡的纯逻辑：角色合并、8–15s 有效口径、波形模拟。无 DOM。 */
import { sampleValid, voiceBadge } from './characterWall'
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
  /** 有 ≥8s 且 ≤15s 的有效样本 */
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
      (a, b) => Number(sampleValid(b.durationSec)) - Number(sampleValid(a.durationSec)) || b.durationSec - a.durationSec
    )
    const longest = samples.reduce((m, s) => Math.max(m, Number(s.durationSec) || 0), 0)
    const hasValid = samples.some((s) => sampleValid(s.durationSec))
    const importance = importanceOf(name, input.importance, samples)
    cards.push({
      name,
      importance,
      samples,
      longest,
      valid: hasValid,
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

/* ---------- 音色设计（参考音生成）纯逻辑 ---------- */

/** 试听文本字数：按 Unicode 码点算，一个汉字 = 1。 */
export function previewCharCount(text: string): number {
  return Array.from(text).length
}

/**
 * 预计时长 = 字数 / 4.2（与主进程 voiceDesignService.estimateSec 同口径）。
 * 只用于 UI 提示与超限判断；真实时长以媒体元数据为准。
 */
export function estimateSec(text: string): number {
  return Math.round((previewCharCount(text) / 4.2) * 10) / 10
}

/** 14.5s 起标黄，15s 起禁止生成（后端 adopt 也是 2–15s 口径）。 */
export const PREVIEW_WARN_SEC = 14.5
export const PREVIEW_MAX_SEC = 15
/** 15s 上限对应的字数：63 字 = 15.0s。 */
export const PREVIEW_MAX_CHARS = 63

export interface PreviewLimit {
  sec: number
  chars: number
  /** 超过 14.5s：提示标黄 */
  warn: boolean
  /** 超过 15s：禁止生成 */
  disabled: boolean
  /** 超限原因；正常时为空串 */
  reason: string
}

export function previewLimit(text: string): PreviewLimit {
  const chars = previewCharCount(text)
  const sec = estimateSec(text)
  const warn = sec > PREVIEW_WARN_SEC
  const disabled = sec > PREVIEW_MAX_SEC
  const reason = disabled
    ? `预计 ${sec}s 超过 15s：删到 ${PREVIEW_MAX_CHARS} 字以内`
    : warn
      ? `预计 ${sec}s，接近 15s 上限`
      : ''
  return { sec, chars, warn, disabled, reason }
}

/** 实际时长能否采用：2–15s（与后端 adopt 校验同口径）。 */
export function adoptableSec(durationSec: number | null | undefined): boolean {
  return typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 2 && durationSec <= 15
}

export interface VoiceDesignCandidateLike {
  id: string
  characterId: string
  trialPath: string | null
  durationSec: number | null
  status: string
}

/** 合并候选：按 id 去重，保留已有顺序、新的追加（重试只补失败那条，不打乱已成功的顺序）。 */
export function mergeCandidates<T extends { id: string }>(prev: readonly T[], incoming: readonly T[]): T[] {
  const seen = new Set(prev.map((item) => item.id))
  const merged = [...prev]
  for (const item of incoming) {
    if (!item.id || seen.has(item.id)) continue
    seen.add(item.id)
    merged.push(item)
  }
  return merged
}

export type DesignSlotStatus = 'pending' | 'running' | 'done' | 'failed'

export interface DesignSlot {
  index: number
  status: DesignSlotStatus
  candidateId?: string
  error?: string
}

/** 3 条候选的串行槽位。 */
export function createDesignSlots(count = 3): DesignSlot[] {
  const total = Math.max(1, Math.trunc(count) || 1)
  return Array.from({ length: total }, (_, index) => ({ index, status: 'pending' as const }))
}

/** 串行队列下一个待跑下标；全部跑完返回 null。 */
export function nextSlotIndex(slots: readonly DesignSlot[]): number | null {
  const slot = slots.find((item) => item.status === 'pending')
  return slot ? slot.index : null
}

export function failedSlotIndices(slots: readonly DesignSlot[]): number[] {
  return slots.filter((item) => item.status === 'failed').map((item) => item.index)
}

/** 重试只把 failed 重置成 pending，done / running 一律不动。 */
export function retryFailedSlots(slots: readonly DesignSlot[]): DesignSlot[] {
  return slots.map((item) => (item.status === 'failed' ? { index: item.index, status: 'pending' as const } : item))
}

/** 生成进度：current 用于「1/3…」，done/failed 用于收尾文案。 */
export function designProgress(slots: readonly DesignSlot[]): {
  current: number
  total: number
  done: number
  failed: number
} {
  const total = slots.length
  const running = slots.find((item) => item.status === 'running')
  const done = slots.filter((item) => item.status === 'done').length
  const failed = slots.filter((item) => item.status === 'failed').length
  const current = running ? running.index + 1 : Math.min(done + failed + 1, total)
  return { current, total, done, failed }
}

export interface DesignErrorLike {
  code: string
  message: string
  hints?: string[]
}

/** contracts 给 PROVIDER_ERROR 兜底的泛化提示，对音色设计没有指导意义，先过滤掉。 */
const GENERIC_HINTS = new Set(['检查模型名与请求参数', '稍后重试或换供应商'])

/** 失败提示：优先用适配器给的专属 hints，其次按错误文案/码给可执行动作。 */
export function designErrorText(error: DesignErrorLike): string {
  const hint = (error.hints ?? []).find((item) => {
    const text = item?.trim() ?? ''
    return text.length > 0 && !GENERIC_HINTS.has(text)
  })
  if (hint) return `${error.message}；${hint}`
  if (/限流/.test(error.message)) return `${error.message}；等 1 分钟再点生成，别连续重试`
  if (/余额/.test(error.message)) return `${error.message}；到 MiniMax 控制台充值后重试`
  if (/鉴权|区域/.test(error.message)) return `${error.message}；到「设置 → 音色设计」核对 Key 与大陆/海外区域`
  if (error.code === 'AUTH') return `${error.message}；到「设置 → 音色设计」填 MiniMax API Key 并保存`
  if (error.code === 'PROJECT_NOT_FOUND') return '先打开项目再生成参考音'
  if (error.code === 'VALIDATION') return error.message
  return `${error.message}（${error.code}）`
}
