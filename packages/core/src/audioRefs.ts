import {
  NARRATOR_NAME,
  isNarratorSpeaker,
  resolveLineKind
} from './dialogue'
import type { NarratorAudioConfig, ScriptLineKind } from './dialogue'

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

/** 一段里的一句台词：分配只看「谁说的」和「哪一类」。 */
export interface AudioLine {
  speaker: string
  text?: string | null
  /** dialogue / vo / inner / action；缺省按说话人与文本兜底 */
  kind?: string | null
}

/* ---------- 旁白 ---------- */
// NARRATOR_NAME / NARRATOR_ALIASES / isNarratorSpeaker / NarratorAudioConfig 见 ./dialogue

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
 * 心声分配（用户定稿规则）：
 * - 心声是「画面上这个人心里在说、嘴不动」，用**该角色本人**的 10s 音色；
 * - 本人没有 10s 样本 → 本段不给参考音频，不借用主角/旁白音色（遵守「10s 或没有」）；
 * - NPC 仍不参与音色分配；
 * - 一句 10s 顶满预算，多人心声按主角 > 配角取第一个有本人样本的人。
 */
function allocateInnerAudio(input: {
  inner: string[]
  speakers: string[]
  samples: VoiceSample[]
  perClipMax: number
  maxTotalSec: number
  importance?: Record<string, 'lead' | 'support' | 'npc'>
}): AudioAllocation {
  const { inner, speakers, samples, perClipMax, maxTotalSec, importance } = input
  const rank = (c: string): number => (importance?.[c] === 'lead' ? 0 : importance?.[c] === 'support' ? 1 : 2)
  const candidates = [...inner]
    .filter((c) => importance?.[c] !== 'npc')
    .sort((a, b) => rank(a) - rank(b))
  // 每个心声说话人只认自己的样本，绝不回退到主角或旁白
  const chosen = candidates.map((c) => pickTenSec(samples, c, perClipMax)).find((s): s is VoiceSample => s !== null) ?? null

  if (!chosen) {
    const npcOnly = inner.length > 0 && inner.every((c) => importance?.[c] === 'npc')
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: unique(inner),
      note: npcOnly
        ? '心声说话人是 NPC，NPC 不参与音色分配（用户规则：10s 或没有）'
        : '心声没有本人 ≥10s 音色样本；按“10s 或没有”不分配，不借用主角或旁白音色'
    }
  }

  const duration = Math.min(10, chosen.durationSec, perClipMax, maxTotalSec)
  if (duration < 10) {
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: [chosen.character],
      note: `「${chosen.character}」本人样本不足 10s，心声按规则不分配`
    }
  }

  return {
    clips: [{ ...chosen, durationSec: 10 }],
    totalSec: 10,
    missing: speakers.filter((c) => c !== chosen.character),
    truncatedCharacters: [],
    note: `心声用本人：使用「${chosen.character}」10s 样本（画外，本人不开口）`
  }
}

function unique(names: string[]): string[] {
  return [...new Set(names.filter(Boolean))]
}

/**
 * 参考音频分配（用户定稿规则：10s 或没有）
 * - 台词分三类（dialogue / vo / inner），按类和说话人取样本：
 *   · vo 旁白（介绍旁白）：走旁白分配——旁白 10s 优先；勾了使用主角音色 / 旁白无样本才回退主角；
 *   · inner 心声：用该角色**本人** 10s；本人没有就不给，不借主角或旁白；
 *   · dialogue 开口对白：只给一个人——主角优先，其次配角，NPC 不参与。
 * - 「三人同框只给主角」只统计**开口对白**的说话人；旁白与心声不计入。
 * - 一句 10s 顶满预算（15s 预算下只发一条）。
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
    /** 每句台词的分类；不给时按「全部开口对白」的老规则处理 */
    lines?: AudioLine[]
  } = {}
): AudioAllocation {
  const maxTotalSec = opts.maxTotalSec ?? 15
  const perClipMax = opts.perClipMax ?? 15
  const all = unique(speakers.filter((s) => s && s !== '未知'))

  const narratorName = opts.narrator?.name ?? NARRATOR_NAME
  const narratorAliases = opts.narrator?.aliases ?? []

  // 每句台词按类归并：旁白 / 开口对白 / 心声；动作描写不出声，直接不算。
  const lines = (opts.lines ?? []).filter((l) => (l.speaker ?? '').trim() && (l.speaker ?? '').trim() !== '未知')
  const kindOf = (line: AudioLine): ScriptLineKind => resolveLineKind(line, narratorAliases)
  const speakersOf = (kind: ScriptLineKind): string[] =>
    unique(lines.filter((l) => kindOf(l) === kind).map((l) => (l.speaker ?? '').trim()))
  const voSpeakers = lines.length ? speakersOf('vo') : []
  const dialogueSpeakers = lines.length ? speakersOf('dialogue') : all
  const innerSpeakers = lines.length ? speakersOf('inner') : []

  const narratorSpeaker = all.find((c) => isNarratorSpeaker(c, narratorAliases))
  if (voSpeakers.length > 0 || narratorSpeaker) {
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

  // 整段只有动作描写，没有出声台词 → 不发参考音频
  if (lines.length > 0 && dialogueSpeakers.length === 0 && innerSpeakers.length === 0) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [],
      note: '本段没有出声台词（只有动作描写），不分配参考音频'
    }
  }

  // 只有心声（没有开口对白）：用本人音色，没有就不给
  if (dialogueSpeakers.length === 0 && innerSpeakers.length > 0) {
    return allocateInnerAudio({
      inner: innerSpeakers,
      speakers: all,
      samples,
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
  // 「三人同框保主角」只看开口对白的人，旁白/心声不计入。
  const basis = dialogueSpeakers.length ? dialogueSpeakers : all
  const leadChar = basis.find((c) => impOf(c) === 'lead')
  const supportChar = basis.find((c) => impOf(c) === 'support')
  const untyped = basis.filter((c) => impOf(c) === undefined)
  const inferredLead = untyped.find((c) => samples.some((s) => s.character === c && s.isLead))
  const chosen =
    leadChar ?? supportChar ?? inferredLead ?? untyped.find((c) => tenSec(c)) ?? null

  const innerNote = innerSpeakers.length ? `；心声（${innerSpeakers.join('、')}）另需本人样本，本段只给开口对白` : ''

  const npcOnly = basis.length > 0 && basis.every((c) => impOf(c) === 'npc')
  if (npcOnly || !chosen) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [],
      note: (npcOnly ? 'NPC 不参与音色分配（用户规则：10s 或没有）' : '没有可用的 10s 音色样本，本段不出声') + innerNote
    }
  }

  const sample = tenSec(chosen)
  if (!sample) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [chosen],
      note: `「${chosen}」没有 ≥10s 的音色样本；按“10s 或没有”规则本段不分配${innerNote}`
    }
  }

  const duration = Math.min(10, sample.durationSec, perClipMax, maxTotalSec)
  const clips = duration >= 10 ? [{ ...sample, durationSec: 10 }] : []
  return {
    clips,
    totalSec: clips.length ? 10 : 0,
    missing: clips.length ? all.filter((c) => c !== chosen) : all,
    truncatedCharacters: clips.length ? [] : [chosen],
    note: (clips.length
      ? `只给「${chosen}」10s（${impOf(chosen) === 'lead' ? '主角' : impOf(chosen) === 'support' ? '配角' : '默认'}）`
      : `「${chosen}」样本不足 10s，按规则不分配`) + innerNote
  }
}
