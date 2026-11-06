import { z } from 'zod'

/**
 * 提示词档位：只影响「人物动作描写」的细度，不改变分镜/台词/参考图规则。
 * - simple   简约：只写必要动作（历史默认风格）
 * - emotion  情绪：细写微表情、眼神、呼吸、停顿、手部小动作
 * - detailed 细致：写动作工序、朝向、重心、手脚位置，最多 2–3 个关键动作
 */
export const PromptLevelSchema = z.enum(['simple', 'emotion', 'detailed'])
export type PromptLevel = z.infer<typeof PromptLevelSchema>

export const DEFAULT_PROMPT_LEVEL: PromptLevel = 'simple'

/** 每段一个剧情类型：文戏 / 武戏。 */
export const SegmentGenreSchema = z.enum(['drama', 'action'])
export type SegmentGenre = z.infer<typeof SegmentGenreSchema>

export const DEFAULT_SEGMENT_GENRE: SegmentGenre = 'drama'

export const PROMPT_LEVELS: readonly PromptLevel[] = ['simple', 'emotion', 'detailed']

export const PROMPT_LEVEL_LABELS: Record<PromptLevel, string> = {
  simple: '简约',
  emotion: '情绪',
  detailed: '细致'
}

export const SEGMENT_GENRE_LABELS: Record<SegmentGenre, string> = {
  drama: '文戏',
  action: '武戏'
}

export function isPromptLevel(value: unknown): value is PromptLevel {
  return value === 'simple' || value === 'emotion' || value === 'detailed'
}

export function isSegmentGenre(value: unknown): value is SegmentGenre {
  return value === 'drama' || value === 'action'
}

export function promptLevelOrDefault(value: unknown): PromptLevel {
  return isPromptLevel(value) ? value : DEFAULT_PROMPT_LEVEL
}

export function genreOrDefault(value: unknown): SegmentGenre {
  return isSegmentGenre(value) ? value : DEFAULT_SEGMENT_GENRE
}

/** 三档动作描写规则（中文常量；渲染时注入提示词正文）。 */
export const PROMPT_LEVEL_RULES: Record<PromptLevel, readonly string[]> = {
  simple: ['只写必要动作，一个动作交代清楚就收；不铺陈微表情与表演细节。'],
  emotion: [
    '细写面部微表情、眼神、呼吸、停顿与手部小动作。',
    '用可表演的动作表达情绪；禁止「伤心」「开心」「生气」这类泛用词。'
  ],
  detailed: [
    '写清动作工序（先……再……）、身体朝向、重心、手脚位置与力量传导顺序。',
    '每镜最多 2–3 个关键动作，必须克制，避免过拟合。'
  ]
}

/**
 * 武戏规则：从公开的武打/动作设计资料归纳，写成中文常量，随 action 段注入提示词。
 * 只写「能拍出来」的动作，不写空泛的招式形容词。
 */
export const ACTION_GENRE_RULES: readonly string[] = [
  '蓄力：重心后移、肩背绷紧、呼吸一顿，动作起势先停半拍。',
  '发力：蹬地、转胯，拳或兵器随腰走，动作有先后，不并成一下。',
  '接触：写清接触点、受力方向与身体形变（后撤的脚、压下的肩、绷住的颈）。',
  '反馈：对手后仰、退步、表情变化，带起尘土、衣角与滞后半拍的声音。',
  '镜头：跟拍、推近接触点、短切，动作写完再收，不在半空切走。',
  '台词仍按 dialogue/vo/inner 标注，不重复写口型。',
  '禁止「激烈打斗」「大战三百回合」这类空泛词，只写具体的动作与受力。'
]

/**
 * 渲染时拼到提示词正文末尾的表演/动作段。
 * drama 只注入档位规则；action 再追加武戏规则。
 */
export function buildPerformanceGuide(input: { level: PromptLevel; genre: SegmentGenre }): string {
  const level = promptLevelOrDefault(input.level)
  const genre = genreOrDefault(input.genre)
  const lines: string[] = [
    `【表演档位】${PROMPT_LEVEL_LABELS[level]}`,
    ...PROMPT_LEVEL_RULES[level].map((rule) => `- ${rule}`)
  ]
  if (genre === 'action') {
    lines.push(
      '',
      '【武戏动作】按蓄力 → 发力 → 接触 → 反馈的顺序写，镜头写完再收：',
      ...ACTION_GENRE_RULES.map((rule) => `- ${rule}`)
    )
  }
  return lines.join('\n')
}

/* ---------- 重跑反馈 ---------- */

/** 重跑反馈对话框里的快捷不满意项。 */
export const RERUN_ISSUES: readonly string[] = ['脸崩', '动作太小', '情绪不对', '口型不齐', '画面脏', '其他']

export function formatRerunIssue(chips: readonly string[], other?: string): string {
  const picked = chips.map((c) => c.trim()).filter(Boolean)
  const extra = (other ?? '').trim()
  if (extra) {
    const idx = picked.indexOf('其他')
    if (idx >= 0) picked[idx] = `其他：${extra}`
    else picked.push(`其他：${extra}`)
  }
  return picked.filter((c) => c !== '其他' || extra).join('、')
}
