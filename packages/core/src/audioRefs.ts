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

/* ---------- 旁白 ---------- */

/** 角色库里固定的旁白条目名（每个项目一条，只给音色、不出人设图）。 */
export const NARRATOR_NAME = '旁白'

/** 抽取结果里常见的叙述者写法；用户也可以在旁白条目上补别名。 */
export const NARRATOR_ALIASES = ['叙述者', '叙述', '画外音', '画外', '解说']

const NARRATOR_PATTERN = /旁白|叙述|画外音/

/**
 * 判断一个 speaker 是否算旁白：固定名、内置别名，或旁白条目上自定义的别名。
 * 抽取出的「叙述者」「画外音」都走旁白音色，不单独占角色。
 */
export function isNarratorSpeaker(name: string, aliases: readonly string[] = []): boolean {
  const n = (name ?? '').trim()
  if (!n) return false
  if (n === NARRATOR_NAME || NARRATOR_ALIASES.includes(n)) return true
  if (aliases.some((a) => a.trim() === n)) return true
  return NARRATOR_PATTERN.test(n)
}

export interface NarratorAudioConfig {
  /** 旁白音色样本挂在哪个角色名下，默认「旁白」 */
  name?: string
  /** 旁白条目的别名（剧本抽取出的叙述者等） */
  aliases?: string[]
  /** 勾选「旁白使用主角音色」 */
  useLead?: boolean
}

const MIN_SAMPLE_SEC = 10

/** 某角色可用的 10s 样本；与「10s 或没有」口径一致。 */
function pickTenSec(samples: VoiceSample[], character: string, perClipMax: number): VoiceSample | null {
  const candidates = samples
    .filter((s) => s.character === character && s.durationSec >= MIN_SAMPLE_SEC && s.durationSec <= perClipMax)
    .sort((a, b) => (b.isLead ? 1 : 0) - (a.isLead ? 1 : 0) || a.durationSec - b.durationSec)
  return candidates[0] ?? null
}

/** 回退用：优先按重要度找主角，其次按样本上的 isLead 推断。 */
function pickLeadTenSec(
  samples: VoiceSample[],
  importance: Record<string, 'lead' | 'support' | 'npc'> | undefined,
  narratorName: string,
  perClipMax: number
): VoiceSample | null {
  const leadNames = Object.keys(importance ?? {}).filter(
    (name) => importance?.[name] === 'lead' && name !== narratorName
  )
  for (const name of leadNames) {
    const sample = pickTenSec(samples, name, perClipMax)
    if (sample) return sample
  }
  const inferred = samples
    .filter(
      (s) =>
        s.character !== narratorName &&
        s.isLead === true &&
        s.durationSec >= MIN_SAMPLE_SEC &&
        s.durationSec <= perClipMax
    )
    .sort((a, b) => a.durationSec - b.durationSec)
  return inferred[0] ?? null
}

/**
 * 旁白分配（用户定稿规则）：
 * - 某段 speakers 含旁白（或叙述者别名）时，优先用旁白自己的 10s 样本；
 * - 勾了「旁白使用主角音色」，或旁白没有有效 10s 样本 → 回退主角的 10s 样本；
 * - 仍然只出一条 10s，旁白不参与「三人同框保主角」的多人分配（它本来就不出人设图）。
 */
function allocateNarratorAudio(input: {
  speakers: string[]
  samples: VoiceSample[]
  narratorName: string
  narratorAliases: string[]
  useLead: boolean
  perClipMax: number
  maxTotalSec: number
  importance?: Record<string, 'lead' | 'support' | 'npc'>
}): AudioAllocation {
  const { speakers, samples, narratorName, narratorAliases, useLead, perClipMax, maxTotalSec, importance } = input
  const isNarrator = (c: string): boolean => isNarratorSpeaker(c, narratorAliases)
  const others = speakers.filter((c) => !isNarrator(c))
  const narratorSample = useLead ? null : pickTenSec(samples, narratorName, perClipMax)
  const leadSample = pickLeadTenSec(samples, importance, narratorName, perClipMax)
  const chosen = narratorSample ?? leadSample

  if (!chosen) {
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: [narratorName],
      note: useLead
        ? `旁白使用主角音色，但主角没有 ≥10s 样本，本段不分配`
        : `「${narratorName}」和主角都没有 ≥10s 样本，本段不分配`
    }
  }

  const duration = Math.min(10, chosen.durationSec, perClipMax, maxTotalSec)
  if (duration < 10) {
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: [chosen.character],
      note: `「${chosen.character}」样本不足 10s，按规则不分配`
    }
  }

  const clips = [{ ...chosen, durationSec: 10 }]
  return {
    clips,
    totalSec: 10,
    missing: others.filter((c) => c !== chosen.character),
    truncatedCharacters: [],
    note:
      narratorSample !== null
        ? `旁白优先：使用「${narratorName}」10s 样本`
        : useLead
          ? `旁白使用主角音色：使用「${chosen.character}」10s 样本`
          : `「${narratorName}」没有 ≥10s 样本，回退主角「${chosen.character}」10s 样本`
  }
}

/**
 * 参考音频分配（用户定稿规则：10s 或没有）
 * - 某段 speakers 含旁白（或叙述者别名）：优先旁白 10s；勾了使用主角音色 / 旁白无样本才回退主角。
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
    narrator?: NarratorAudioConfig
  } = {}
): AudioAllocation {
  const maxTotalSec = opts.maxTotalSec ?? 15
  const perClipMax = opts.perClipMax ?? 15
  const all = [...new Set(speakers.filter((s) => s && s !== '未知'))]

  const narratorName = opts.narrator?.name ?? NARRATOR_NAME
  const narratorAliases = opts.narrator?.aliases ?? []
  const narratorSpeaker = all.find((c) => isNarratorSpeaker(c, narratorAliases))
  if (narratorSpeaker) {
    return allocateNarratorAudio({
      speakers: all,
      samples,
      narratorName,
      narratorAliases,
      useLead: opts.narrator?.useLead === true,
      perClipMax,
      maxTotalSec,
      importance: opts.importance
    })
  }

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
