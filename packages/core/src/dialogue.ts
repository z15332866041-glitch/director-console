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

/* ---------- 台词三分类 ---------- */

/**
 * 台词分类（与 contracts 的 ScriptDialogueKind 一致）：
 * - dialogue 对白：画面角色开口，口型匹配，用该角色自己的 10s 音色；
 * - vo 介绍旁白：局外旁白，画面里所有人物都不开口，用全篇统一的旁白音色；
 * - inner 心声：画面中某角色的内心活动，该角色不开口，用该角色本人的 10s 音色；
 * - action 动作描写：不是台词，不出声。
 */
export type ScriptLineKind = 'dialogue' | 'vo' | 'inner' | 'action'

const LINE_KINDS: readonly ScriptLineKind[] = ['dialogue', 'vo', 'inner', 'action']

export function isScriptLineKind(value: unknown): value is ScriptLineKind {
  return typeof value === 'string' && (LINE_KINDS as readonly string[]).includes(value)
}

/** 台词里显式写出的心事标记：（心声）/（内心）/（独白），只在兜底判断时使用。 */
const INNER_MARK = /^[\s（(【[]*(?:心声|内心独白|内心|独白)/i

/** 文本里明确写着「画外」也按旁白处理。 */
const VO_MARK = /^[\s（(【[]*(?:画外音?|旁白|VO|OS)/i

export interface LineKindInput {
  speaker?: string | null
  text?: string | null
  /** 抽取/分镜里存的显式分类 */
  kind?: string | null
}

/**
 * 兜底判定一句台词属于哪一类：
 * 1. 说话人是旁白 → vo（旁白永远不开口）；
 * 2. 显式 kind 是 vo / inner / action → 照用；
 * 3. 文本以「（心声）（内心）（独白）」这类标记开头 → inner；
 * 4. 其余都是 dialogue。
 * 显式 dialogue 但文本带心事标记时仍按 inner（旧数据里 kind 全被写成 dialogue）。
 */
export function resolveLineKind(line: LineKindInput, narratorAliases: readonly string[] = []): ScriptLineKind {
  const speaker = (line.speaker ?? '').trim()
  if (isNarratorSpeaker(speaker, narratorAliases)) return 'vo'
  const explicit = isScriptLineKind(line.kind) ? line.kind : undefined
  if (explicit === 'vo' || explicit === 'inner' || explicit === 'action') return explicit
  const text = (line.text ?? '').trim()
  if (INNER_MARK.test(text)) return 'inner'
  if (VO_MARK.test(text)) return 'vo'
  return explicit ?? 'dialogue'
}

/** 页面上的分类名。 */
export const LINE_KIND_LABEL: Record<ScriptLineKind, string> = {
  dialogue: '对白',
  vo: '旁白',
  inner: '心声',
  action: '动作'
}

/**
 * 提示词里每句台词的标注：三种口径必须分清楚。
 * - 对白：开口，口型匹配；
 * - 旁白：画外，画面人物一律不开口（不写口型幅度）；
 * - 心声：画外，本人不开口（不写口型幅度）。
 */
export function lineAnnotation(kind: ScriptLineKind): string {
  switch (kind) {
    case 'vo':
      return '（旁白 · 画外 · 画面人物不开口）'
    case 'inner':
      return '（内心独白 · 画外 · 不说话不开口）'
    case 'action':
      return '（动作 · 不出声）'
    default:
      return '（开口 · 口型匹配）'
  }
}
