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
 * 参考音频分配（用户定稿规则：10s 或没有）
 * - 只给一个人：主角优先，其次配角；NPC 不参与。
 * - 主角 + 配角同段：只给主角 10s。
 * - 三人及以上同框：只给主角 10s。
 * - 样本必须 ≥10s；没有 10s 样本就当没有音色，降级为 missing。
 * - 单人且是 NPC：不分配。
 * - 名额/总时长上限只作为兜底（正常 15s 预算下 1 条 10s 足够）。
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
  const maxTotalSec = opts.maxTotalSec ?? 15
  const perClipMax = opts.perClipMax ?? 15
  const all = [...new Set(speakers.filter((s) => s && s !== '未知'))]
  const impOf = (c: string): 'lead' | 'support' | 'npc' | undefined => opts.importance?.[c]
  const byChar = (c: string): VoiceSample[] =>
    samples
      .filter((s) => s.character === c && s.durationSec >= 10)
      .sort((a, b) => (b.isLead ? 1 : 0) - (a.isLead ? 1 : 0) || a.durationSec - b.durationSec)

  const tenSec = (c: string): VoiceSample | null => {
    const cand = byChar(c)
    if (!cand.length) return null
    return cand.find((s) => s.durationSec <= perClipMax) ?? null
  }

  // 只挑一个人：主角 > 配角 > （无重要度时按样本 isLead 推断）> 首个非 NPC
  const leadChar = all.find((c) => impOf(c) === 'lead')
  const supportChar = all.find((c) => impOf(c) === 'support')
  const untyped = all.filter((c) => impOf(c) === undefined)
  const inferredLead = untyped.find((c) => samples.some((s) => s.character === c && s.isLead))
  const chosen =
    leadChar ?? supportChar ?? inferredLead ?? untyped.find((c) => tenSec(c)) ?? null

  const npcOnly = all.length > 0 && all.every((c) => impOf(c) === 'npc')
  if (npcOnly || !chosen) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [],
      note: npcOnly ? 'NPC 不参与音色分配（用户规则：10s 或没有）' : '没有可用的 10s 音色样本，本段不出声'
    }
  }

  const sample = tenSec(chosen)
  if (!sample) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [chosen],
      note: `「${chosen}」没有 ≥10s 的音色样本；按“10s 或没有”规则本段不分配`
    }
  }

  const duration = Math.min(10, sample.durationSec, perClipMax, maxTotalSec)
  const clips = duration >= 10 ? [{ ...sample, durationSec: 10 }] : []
  return {
    clips,
    totalSec: clips.length ? 10 : 0,
    missing: clips.length ? all.filter((c) => c !== chosen) : all,
    truncatedCharacters: clips.length ? [] : [chosen],
    note: clips.length
      ? `只给「${chosen}」10s（${impOf(chosen) === 'lead' ? '主角' : impOf(chosen) === 'support' ? '配角' : '默认'}）`
      : `「${chosen}」样本不足 10s，按规则不分配`
  }
}
