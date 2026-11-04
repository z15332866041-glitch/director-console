export type AudioTarget = 'h3' | 'seedance-2.0' | 'seedance-2.5'

export interface AudioLimits {
  maxClips: number
  maxTotalSec: number
  perClipMax: number
  allowAudioOnly: boolean
}

export const AUDIO_LIMITS: Record<AudioTarget, AudioLimits> = {
  h3: { maxClips: 3, maxTotalSec: 15, perClipMax: 15, allowAudioOnly: true },
  'seedance-2.0': { maxClips: 3, maxTotalSec: 15, perClipMax: 15, allowAudioOnly: false },
  'seedance-2.5': { maxClips: 10, maxTotalSec: 30, perClipMax: 30, allowAudioOnly: true }
}

export function validateAudioPlan(
  target: AudioTarget,
  plan: { clipCount: number; totalSec: number; hasVisualRef: boolean }
): { ok: boolean; message: string } {
  const limits = AUDIO_LIMITS[target]
  if (plan.clipCount > limits.maxClips) {
    return { ok: false, message: `${target} 最多 ${limits.maxClips} 条参考音频，当前 ${plan.clipCount} 条` }
  }
  if (plan.totalSec > limits.maxTotalSec) {
    return { ok: false, message: `${target} 参考音频合计 ≤${limits.maxTotalSec}s，当前 ${plan.totalSec}s` }
  }
  if (!limits.allowAudioOnly && !plan.hasVisualRef) {
    return { ok: false, message: `${target} 不能只用音频，必须同时带参考图或参考视频` }
  }
  return { ok: true, message: '' }
}

export interface VoiceSample {
  character: string
  path: string
  durationSec: number
  isLead?: boolean
  priority?: number
}

export interface AudioAllocation {
  clips: VoiceSample[]
  totalSec: number
  missing: string[]
  truncatedCharacters: string[]
  note: string
}

/**
 * H3 参考音频分配：
 * - 最多 3 条；每条 2–15s；合计 ≤15s
 * - 单人画面：默认 10s；多人：主角优先 10s，配角 5s
 * - 不够 15s 不硬凑；超过 3 人或总时长不够时明确返回 missing
 */
export function allocateAudioRefs(
  speakers: string[],
  samples: VoiceSample[],
  opts: {
    maxClips?: number
    maxTotalSec?: number
    perClipMax?: number
    importance?: Record<string, 'lead' | 'support' | 'npc'>
  } = {}
): AudioAllocation {
  const maxClips = opts.maxClips ?? 3
  const maxTotalSec = opts.maxTotalSec ?? 15
  const perClipMax = opts.perClipMax ?? 15
  const all = [...new Set(speakers.filter((s) => s && s !== '未知'))]
  const impOf = (c: string): 'lead' | 'support' | 'npc' | undefined => opts.importance?.[c]
  // 三人及以上同框：无论是否有 NPC，都只保主角 10s（用户规则：宁可不给配角，也不让全员 5s 崩音色）
  const crowded = all.length >= 3
  // 两人镜头里 NPC 默认不占音频预算；单人镜头仍分配
  const unique = all.length > 1 && !crowded ? all.filter((c) => impOf(c) !== 'npc') : all
  const clips: VoiceSample[] = []
  const missing: string[] = []
  const truncatedCharacters: string[] = []
  const single = unique.length === 1

  const byChar = (c: string): VoiceSample[] =>
    samples
      .filter((s) => s.character === c && s.durationSec >= 2)
      .sort((a, b) => (b.isLead ? 1 : 0) - (a.isLead ? 1 : 0) || a.durationSec - b.durationSec)

  // 三人及以上同框：音频预算不够每人 10s 时，只保主角，避免"人人 5s、人人崩"
  const leadChar =
    unique.find((c) => impOf(c) === 'lead') ?? unique.find((c) => byChar(c).some((s) => s.isLead)) ?? unique[0]
  if (crowded && leadChar) {
    const cand = byChar(leadChar)
    const preferred = cand.find((s) => s.durationSec >= 10 && s.durationSec <= perClipMax) ?? cand.find((s) => s.durationSec <= perClipMax) ?? cand[0]!
    const duration = Math.min(preferred.durationSec, perClipMax, maxTotalSec)
    const skipped = unique.filter((c) => c !== leadChar)
    return {
      clips: duration >= 2 ? [{ ...preferred, durationSec: duration }] : [],
      totalSec: duration >= 2 ? Number(duration.toFixed(2)) : 0,
      missing: [...skipped, ...(duration >= 2 ? [] : [leadChar])],
      truncatedCharacters: [],
      note: `三人及以上同框：只保主角「${leadChar}」${duration}s，配角不分配音频（避免全员 5s 崩音色）`
    }
  }

  let total = 0
  for (const c of unique) {
    if (clips.length >= maxClips) {
      missing.push(c)
      continue
    }
    const candidates = byChar(c)
    if (candidates.length === 0) {
      missing.push(c)
      continue
    }
    const imp = impOf(c)
    const want = single ? 10 : imp === 'lead' ? 10 : 5
    const preferred =
      candidates.find((s) => s.durationSec >= want && s.durationSec <= perClipMax) ??
      candidates.find((s) => s.durationSec <= perClipMax) ??
      candidates[0]!
    const duration = Math.min(preferred.durationSec, perClipMax, maxTotalSec - total)
    if (duration < 2) {
      missing.push(c)
      truncatedCharacters.push(c)
      continue
    }
    clips.push({ ...preferred, durationSec: duration })
    total += duration
  }

  const note = single
    ? '单人画面：优先 10s 样本'
    : clips.length < unique.length
      ? `H3 最多 3 条 / 合计 15s，${missing.length} 个角色未分配`
      : '多人画面：主角 10s + 配角 5s'
  return { clips, totalSec: Number(total.toFixed(2)), missing, truncatedCharacters, note }
}
