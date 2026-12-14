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

const MIN_SAMPLE_SEC = 8

/** 优先挑选音色完整度高（≥5s，且在 5–10s 甜区）的有效音频样本。 */
function sampleScore(s: VoiceSample, minSec: number): number {
  if (minSec <= 5 && s.durationSec >= 5 && s.durationSec <= 10.5) return 0
  return 1
}

/** 某角色可用的有效样本（≥minSec）；与「不足不给」口径一致。 */
function pickValidSample(
  samples: VoiceSample[],
  character: string,
  perClipMax: number,
  minSec = MIN_SAMPLE_SEC
): VoiceSample | null {
  const candidates = samples
    .filter((s) => s.character === character && s.durationSec >= minSec && s.durationSec <= perClipMax)
    .sort(
      (a, b) =>
        sampleScore(a, minSec) - sampleScore(b, minSec) ||
        (b.isLead ? 1 : 0) - (a.isLead ? 1 : 0) ||
        a.durationSec - b.durationSec
    )
  return candidates[0] ?? null
}

/** 回退用：优先按重要度找主角，其次按样本上的 isLead 推断。 */
function pickLeadSample(
  samples: VoiceSample[],
  importance: Record<string, 'lead' | 'support' | 'npc'> | undefined,
  narratorName: string,
  perClipMax: number,
  minSec = MIN_SAMPLE_SEC
): VoiceSample | null {
  const leadNames = Object.keys(importance ?? {}).filter(
    (name) => importance?.[name] === 'lead' && name !== narratorName
  )
  for (const name of leadNames) {
    const sample = pickValidSample(samples, name, perClipMax, minSec)
    if (sample) return sample
  }
  const inferred = samples
    .filter(
      (s) =>
        s.character !== narratorName &&
        s.isLead === true &&
        s.durationSec >= minSec &&
        s.durationSec <= perClipMax
    )
    .sort((a, b) => sampleScore(a, minSec) - sampleScore(b, minSec) || a.durationSec - b.durationSec)
  return inferred[0] ?? null
}

/**
 * 旁白分配（用户定稿规则）：
 * - 某段 speakers 含旁白（或叙述者别名）时，优先用旁白自己的有效样本（≥8s）；
 * - 勾了「旁白使用主角音色」，或旁白没有有效样本 → 回退主角的有效样本；
 * - 仍然只出一条，时长取样本真实时长（封顶 perClipMax），旁白不参与「三人同框保主角」的多人分配。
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
  const narratorSample = useLead ? null : pickValidSample(samples, narratorName, perClipMax)
  const leadSample = pickLeadSample(samples, importance, narratorName, perClipMax)
  const chosen = narratorSample ?? leadSample

  if (!chosen) {
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: [narratorName],
      note: useLead
        ? `旁白使用主角音色，但主角没有 ≥${MIN_SAMPLE_SEC}s 样本，本段不分配`
        : `「${narratorName}」和主角都没有 ≥${MIN_SAMPLE_SEC}s 样本，本段不分配`
    }
  }

  const duration = Math.min(chosen.durationSec, perClipMax, maxTotalSec)
  if (duration < MIN_SAMPLE_SEC) {
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: [chosen.character],
      note: `「${chosen.character}」样本不足 ${MIN_SAMPLE_SEC}s，按规则不分配`
    }
  }

  const clips = [{ ...chosen, durationSec: Math.round(duration * 10) / 10 }]
  return {
    clips,
    totalSec: 10,
    missing: others.filter((c) => c !== chosen.character),
    truncatedCharacters: [],
    note:
      narratorSample !== null
        ? `旁白优先：使用「${narratorName}」${duration}s 样本`
        : useLead
          ? `旁白使用主角音色：使用「${chosen.character}」${duration}s 样本`
          : `「${narratorName}」没有 ≥${MIN_SAMPLE_SEC}s 样本，回退主角「${chosen.character}」${duration}s 样本`
  }
}

/**
 * 心声分配（用户定稿规则）：
 * - 心声是「画面上这个人心里在说、嘴不动」，用**该角色本人**的有效音色（≥8s）；
 * - 本人没有有效样本 → 本段不给参考音频，不借用主角/旁白音色（遵守「≥8s 有效」）；
 * - NPC 仍不参与音色分配；
 * - 一句的有效样本通常就顶满预算，多人心声按主角 > 配角取第一个有本人样本的人。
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
  const chosen = candidates.map((c) => pickValidSample(samples, c, perClipMax)).find((s): s is VoiceSample => s !== null) ?? null

  if (!chosen) {
    const npcOnly = inner.length > 0 && inner.every((c) => importance?.[c] === 'npc')
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: unique(inner),
      note: npcOnly
        ? '心声说话人是 NPC，NPC 不参与音色分配'
        : `心声没有本人 ≥${MIN_SAMPLE_SEC}s 音色样本；不分配，不借用主角或旁白音色`
    }
  }

  const duration = Math.min(chosen.durationSec, perClipMax, maxTotalSec)
  if (duration < MIN_SAMPLE_SEC) {
    return {
      clips: [],
      totalSec: 0,
      missing: speakers,
      truncatedCharacters: [chosen.character],
      note: `「${chosen.character}」本人样本不足 ${MIN_SAMPLE_SEC}s，心声按规则不分配`
    }
  }

  return {
    clips: [{ ...chosen, durationSec: Math.round(duration * 10) / 10 }],
    totalSec: Math.round(duration * 10) / 10,
    missing: speakers.filter((c) => c !== chosen.character),
    truncatedCharacters: [],
    note: `心声用本人：使用「${chosen.character}」${duration}s 样本（画外，本人不开口）`
  }
}

function unique(names: string[]): string[] {
  return [...new Set(names.filter(Boolean))]
}

/**
 * 参考音频分配（用户定稿规则：≥8s 有效，不足就不给）
 * - 台词分三类（dialogue / vo / inner），按类和说话人取样本：
 *   · vo 旁白（介绍旁白）：走旁白分配——旁白有效样本优先；勾了使用主角音色 / 旁白无样本才回退主角；
 *   · inner 心声：用该角色**本人**的有效样本；本人没有就不给，不借主角或旁白；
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
    /** 终极版音画解耦：旁白（vo）与心声（inner）不向视频模型分配参考音频，交由后期自行 TTS 配音 */
    skipOffScreenAudio?: boolean
    /** 最短可用参考音频秒数（默认 8s 兼容旧口径；H3 实测短于 5s 模仿效果变差，传 5） */
    minSampleSec?: number
    /** 多人对白保主配（主角 10s + 配角 5s = 合计 ≤ 15s；其他 NPC 不配音色） */
    multiSpeakerLeadSupport?: boolean
  } = {}
): AudioAllocation {
  const minSampleSec = opts.minSampleSec ?? MIN_SAMPLE_SEC
  const maxClips = opts.maxClips ?? 3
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

  // 终极版音画解耦：旁白（vo）和心声（inner）只生画面、不喂人声给视频模型，彻底杜绝抢口型与乱码人声。
  if (opts.skipOffScreenAudio && lines.length > 0) {
    const hasOffScreen = voSpeakers.length > 0 || innerSpeakers.length > 0
    if (dialogueSpeakers.length === 0) {
      return {
        clips: [],
        totalSec: 0,
        missing: [],
        truncatedCharacters: [],
        note: hasOffScreen
          ? '本段为旁白/心声（纯画面出片，不传参考音频；旁白/心声文案请后期自行 TTS 配音）'
          : '本段没有出声台词（只有动作描写），不分配参考音频'
      }
    }
    // 混合段（既有开口对白又有旁白/心声）：只给开口对白分配参考音，不走旁白/心声分支
  } else {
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
  }

  const impOf = (c: string): 'lead' | 'support' | 'npc' | undefined => opts.importance?.[c]
  const byChar = (c: string): VoiceSample[] =>
    samples
      .filter((s) => s.character === c && s.durationSec >= minSampleSec)
      .sort(
        (a, b) =>
          sampleScore(a, minSampleSec) - sampleScore(b, minSampleSec) ||
          (b.isLead ? 1 : 0) - (a.isLead ? 1 : 0) ||
          a.durationSec - b.durationSec
      )

  const tenSec = (c: string): VoiceSample | null => {
    const cand = byChar(c)
    if (!cand.length) return null
    return cand.find((s) => s.durationSec <= perClipMax) ?? null
  }

  const basis = dialogueSpeakers.length ? dialogueSpeakers : all
  const offScreenNames = unique([...voSpeakers, ...innerSpeakers])
  const innerNote = opts.skipOffScreenAudio
    ? offScreenNames.length
      ? `；旁白/心声（${offScreenNames.join('、')}）走后期自行 TTS 配音，视频本段只给开口对白`
      : ''
    : innerSpeakers.length
      ? `；心声（${innerSpeakers.join('、')}）另需本人样本，本段只给开口对白`
      : ''

  const npcOnly = basis.length > 0 && basis.every((c) => impOf(c) === 'npc')
  if (npcOnly) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [],
      note: 'NPC 不参与音色分配' + innerNote
    }
  }

  // 多人对白保主配模式（用户定稿）：短于 5s 不配；多人对话保主角 10s + 配角 5s（共 ≤ 15s），其他 NPC 不配音色
  if (opts.multiSpeakerLeadSupport && maxClips >= 2) {
    const nonNpcBasis = basis.filter((c) => impOf(c) !== 'npc')
    const rankOf = (c: string): number => {
      if (impOf(c) === 'lead') return 0
      if (impOf(c) === 'support') return 1
      return samples.some((s) => s.character === c && s.isLead) ? 0 : 1
    }
    const orderedCandidates = [...nonNpcBasis].sort((a, b) => rankOf(a) - rankOf(b))
    const validPairs: { character: string; sample: VoiceSample; isLeadRole: boolean }[] = []
    for (const c of orderedCandidates) {
      const s = tenSec(c)
      if (s) validPairs.push({ character: c, sample: s, isLeadRole: rankOf(c) === 0 })
    }
    if (validPairs.length >= 2 && maxTotalSec >= minSampleSec * 2) {
      const primary = validPairs[0]!
      const secondary = validPairs[1]!
      const secondaryDur = Math.round(Math.min(secondary.sample.durationSec, 5, perClipMax) * 10) / 10
      const primaryMax = Math.max(minSampleSec, Math.min(10, maxTotalSec - secondaryDur))
      const primaryDur = Math.round(Math.min(primary.sample.durationSec, primaryMax, perClipMax) * 10) / 10
      if (primaryDur >= minSampleSec && secondaryDur >= minSampleSec && primaryDur + secondaryDur <= maxTotalSec + 0.01) {
        const pickedChars = new Set([primary.character, secondary.character])
        const clips: VoiceSample[] = [
          { ...primary.sample, durationSec: primaryDur },
          { ...secondary.sample, durationSec: secondaryDur }
        ]
        const total = Math.round((primaryDur + secondaryDur) * 10) / 10
        const primaryLabel = primary.isLeadRole ? '主角' : '配角'
        return {
          clips,
          totalSec: total,
          missing: all.filter((c) => !pickedChars.has(c)),
          truncatedCharacters: [],
          note:
            `多人对白保主配：${primaryLabel}「${primary.character}」${primaryDur}s + 配角「${secondary.character}」${secondaryDur}s（共 ${total}s，NPC 不配音色）` +
            innerNote
        }
      }
    }
  }

  // 单人或仅有一人有 ≥minSampleSec 样本：只挑一个人（主角 > 配角 > 推断主角 > 首个非 NPC）
  const leadChar = basis.find((c) => impOf(c) === 'lead')
  const supportChar = basis.find((c) => impOf(c) === 'support')
  const untyped = basis.filter((c) => impOf(c) === undefined)
  const inferredLead = untyped.find((c) => samples.some((s) => s.character === c && s.isLead))
  const chosen =
    leadChar ?? supportChar ?? inferredLead ?? untyped.find((c) => tenSec(c)) ?? null

  if (!chosen) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [],
      note: `没有可用的 ≥${minSampleSec}s 音色样本，本段不出声` + innerNote
    }
  }

  const sample = tenSec(chosen)
  if (!sample) {
    return {
      clips: [],
      totalSec: 0,
      missing: all,
      truncatedCharacters: [chosen],
      note: `「${chosen}」没有 ≥${minSampleSec}s 的音色样本；按规则本段不分配${innerNote}`
    }
  }

  const duration = Math.min(sample.durationSec, perClipMax, maxTotalSec)
  const clips = duration >= minSampleSec ? [{ ...sample, durationSec: Math.round(duration * 10) / 10 }] : []
  return {
    clips,
    totalSec: clips.length ? (clips[0]?.durationSec ?? 0) : 0,
    missing: clips.length ? all.filter((c) => c !== chosen) : all,
    truncatedCharacters: clips.length ? [] : [chosen],
    note: (clips.length
      ? `只给「${chosen}」${clips[0]?.durationSec ?? ''}s（${impOf(chosen) === 'lead' ? '主角' : impOf(chosen) === 'support' ? '配角' : '默认'}）`
      : `「${chosen}」样本不足 ${minSampleSec}s，按规则不分配`) + innerNote
  }
}
