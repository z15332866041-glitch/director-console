import {
  ACTION_GENRE_RULES,
  PROMPT_LEVEL_LABELS,
  PROMPT_LEVEL_RULES,
  genreOrDefault,
  promptLevelOrDefault
} from '@dc/contracts'
import type { LlmRequest, PromptLevel, SegmentGenre } from '@dc/contracts'

/**
 * 档位动作重写：渲染提示词前，用一次 LLM 调用把该段所有 shot.visual 按档位重写。
 * 只改「能拍出来的动作描述」：台词、说话人、景别、镜头时长一律不交给 LLM 改。
 * 结果只写进本次 prompt_rev，不覆盖 shot 表。
 */

export interface VisualShotInput {
  no: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
}

export interface VisualRewriteItem {
  no: number
  visual: string
}

export const VISUAL_REWRITE_SYSTEM = `你是短剧动作指导。按【表演档位】重写每个镜头的动作描述（visual），让它能直接照着拍。
只输出 JSON：{"shots":[{"no":number,"visual":string}]}
硬约束：
- 每个输入的镜头都必须返回一条，no 与输入完全一致，不得增删镜头。
- 只改动作与表演；台词、说话人、景别、运镜、时长都不是你改的内容，也不要在 visual 里复述台词。
- 不新增人物、道具、场景或剧情事实；不写场景光线与美术（交给参考图）。
- 写清人物在画面里的位置、朝向、重心、手部动作、视线落点，以及动作的起止。
- 情绪必须落到可见动作：嘴角、眉、下颌、呼吸、手指、停顿；不写「伤心」「紧张」「愤怒」这类抽象情绪词。
- 一个镜头只写一个主要动作，不堆动作；不重复介绍人物外观和场景（交给参考图）。
- 不解释、不输出 Markdown、不输出代码块。`

export function buildVisualRewriteRequest(input: {
  level: PromptLevel
  genre: SegmentGenre
  shots: VisualShotInput[]
}): LlmRequest {
  const level = promptLevelOrDefault(input.level)
  const genre = genreOrDefault(input.genre)
  const payload = {
    level,
    levelLabel: PROMPT_LEVEL_LABELS[level],
    levelRules: [...PROMPT_LEVEL_RULES[level]],
    genre,
    genreRules: genre === 'action' ? [...ACTION_GENRE_RULES] : [],
    shots: input.shots.map((shot) => ({
      no: shot.no,
      size: shot.size ?? '',
      camera: shot.camera ?? '',
      visual: shot.visual,
      line: shot.line ?? '',
      speaker: shot.speaker ?? ''
    }))
  }
  return {
    system: VISUAL_REWRITE_SYSTEM,
    temperature: 0.4,
    messages: [
      {
        role: 'user',
        content: `档位：${PROMPT_LEVEL_LABELS[level]}（${level}）${genre === 'action' ? '；武戏' : '；文戏'}
请按档位规则重写下面每个镜头的动作描述。输入：
${JSON.stringify(payload)}`
      }
    ]
  }
}

/** 解析 LLM 返回的 {"shots":[...]}；坏数据直接抛错，由调用方回退原文并 warning。 */
export function parseVisualRewrite(value: unknown): VisualRewriteItem[] {
  const raw = value as { shots?: unknown } | null
  const list = raw && typeof raw === 'object' ? raw.shots : null
  if (!Array.isArray(list)) throw new Error('动作重写缺少 shots 数组')
  const out: VisualRewriteItem[] = []
  const seen = new Set<number>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const no = Number((item as { no?: unknown }).no)
    const visual = (item as { visual?: unknown }).visual
    if (!Number.isInteger(no) || no < 1) continue
    if (typeof visual !== 'string' || !visual.trim()) continue
    if (seen.has(no)) continue
    seen.add(no)
    out.push({ no, visual: visual.trim() })
  }
  if (out.length === 0) throw new Error('动作重写没有返回任何有效镜头')
  return out
}
