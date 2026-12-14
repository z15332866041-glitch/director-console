import { z } from 'zod'

/**
 * 提示词档位：只影响「人物动作描写」的细度，不改变分镜/台词/参考图规则。
 * - simple   简约：只写必要动作（历史默认风格）
 * - emotion  情绪：细写面部微表情、眼神、呼吸、停顿
 * - detailed 细致：写动作工序与朝向，最多 2–3 个关键动作
 *
 * 【镜头重心】实测教训（段6 近景切头）：把重心、脚跟、手指、肩线等身体细部
 * 逐项罗列进 visual，会把视频模型的构图重心从面部拉到下半身，近景/中景裁掉
 * 头顶。三档一律不写身体细部清单；画面重心始终在脸与视线。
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

/** 三档动作描写规则（中文常量；渲染时注入提示词正文与 LLM 动作重写）。 */
export const PROMPT_LEVEL_RULES: Record<PromptLevel, readonly string[]> = {
  simple: [
    '只写 1 个核心动作与清晰视线落点，交代清楚即收；不铺陈冗余细部，不写身体零件清单。',
    '人物神态与说话语气必须贴合台词情绪，禁止一刀切写成面无表情或平淡朗读。'
  ],
  emotion: [
    '把画面重心锁在人物面部与眼神：细写眉眼起伏、嘴角弧度、眼神焦点变化、开口前的微吸气或停顿。',
    '情绪必须外化成可见的面部反应与真实的说话语气（tone），禁止抽象词，也不靠手指/肩线等小动作硬堆。'
  ],
  detailed: [
    '按「起势 → 核心动作 → 停稳落点」写清 1 个主动作的先后节奏（先……再……），带清人物朝向与互动对象，每镜最多 2–3 个关键节拍。',
    '画面重心仍在面部与视线；动作与说话语气同步推进，不逐项罗列重心、脚步、指节等身体内部细部，避免切头与过拟合。'
  ]
}

/** 信息流广告推销专用三档规则：高能量直视镜头、表情饱满、推销口播感拉满。 */
export const INFOFLOW_LEVEL_RULES: Record<PromptLevel, readonly string[]> = {
  simple: [
    '信息流主播直视镜头，只写 1 个利落的带货核心动作（举品展示/指向门头/手势强调），配合饱满神态干脆收住。',
    '说话语气紧凑热情、吐字利落，按钩子/卖点/价格/催单自然带出重音，绝不平淡朗读。'
  ],
  emotion: [
    '把信息流推销情绪拉满到脸上：开场钩子抬眉睁眼显震惊反差，报卖点时眼神发亮带笑，报低价时眉眼上扬压重音，收口时灿烂微笑热情催单。',
    '视线全程与镜头强互动，说话语气（tone）高亢急促或热情上扬，像真实探店/同城带货主播面对面安利。'
  ],
  detailed: [
    '写清带货动作的 2–3 拍连贯节拍（如：快步迎镜头举品至脸侧 → 随重音微晃产品袋强调 → 微笑定格直视镜头），起手即动零拖沓。',
    '面部表情随台词重音同步起伏，产品正面朝向镜头自然清晰，说话语气紧凑带爆点，绝不出现僵硬站桩或播音腔。'
  ]
}

/**
 * 武戏规则：从公开的武打/动作设计资料归纳，写成中文常量，随 action 段注入提示词。
 * 只写「能拍出来」的动作，不写空泛的招式形容词。
 * 同样遵守「画面重心在面部」：不写重心/蹬地/转胯这类身体内部细节，只写动作结果与接触点。
 */
export const ACTION_GENRE_RULES: readonly string[] = [
  '蓄力：起势先停半拍，两人朝向与左右站位写死，不写重心与呼吸细节。',
  '发力：拳或兵器随动作走向打出，动作有先后，不并成一下。',
  '接触：写清接触点与可见结果（后仰、退步、物件掉落），不写受力传导的身体内部过程。',
  '反馈：对手后仰、退步、表情变化，带起尘土、衣角与滞后半拍的声音。',
  '镜头：跟拍、推近接触点、短切，动作写完再收，不在半空切走。',
  '台词仍按 dialogue/vo/inner 标注，不重复写口型。',
  '禁止「激烈打斗」「大战三百回合」这类空泛词，只写具体的动作与结果。'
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
