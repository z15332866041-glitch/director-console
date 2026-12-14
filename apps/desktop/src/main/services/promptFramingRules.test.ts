/**
 * 「镜头重心在面部」契约测试。
 * 实测教训（段6 近景切头）：visual 里堆重心/脚跟/手指/肩线等身体细部，会把视频
 * 模型的构图注意力从脸拉到下半身，近景/中景裁掉头顶。做法是做减法——改生成指令，
 * 不在最终 H3 提示词里加「头部完整入画」这类约束句。
 */
import { describe, expect, it } from 'vitest'
import { ACTION_GENRE_RULES, PROMPT_LEVEL_RULES, buildPerformanceGuide } from '@dc/contracts'
import { VISUAL_REWRITE_SYSTEM, buildVisualRewriteRequest } from './visualRewrite'
import {
  DRAMA_STORYBOARD_RULES,
  STORYBOARD_COMPRESS_SYSTEM,
  STORYBOARD_SYSTEM,
  buildStoryboardRequest
} from './storyboardPrompt'

/** 会诱导过度描写身体细部、把构图重心拉离面部的词。
 *  注意「画面重心/面部重心」是正当的构图用语，不能一刀切禁「重心」二字。 */
const BODY_DETAIL_WORDS = [
  '重心压', '重心前移', '重心后移', '重心移到',
  '脚跟', '手指', '手腕', '肩线', '转胯', '蹬地',
  '力量传导', '手脚位置'
]

describe('提示词生成规则：画面重心在面部', () => {
  it('VISUAL_REWRITE_SYSTEM 不再要求逐项罗列身体细部，且明确以面部为重心', () => {
    expect(VISUAL_REWRITE_SYSTEM).toContain('面部')
    expect(VISUAL_REWRITE_SYSTEM).toContain('视线')
    // 旧的诱导句「写清人物在画面里的位置、朝向、重心、手部动作、视线落点」必须消失
    expect(VISUAL_REWRITE_SYSTEM).not.toContain('写清人物在画面里的位置、朝向、重心、手部动作')
    expect(VISUAL_REWRITE_SYSTEM).toMatch(/不逐项罗列/)
  })

  it('分镜 system 同样不诱导身体细部', () => {
    expect(STORYBOARD_SYSTEM).toContain('画面重心始终在脸')
    expect(STORYBOARD_SYSTEM).toMatch(/不逐项罗列/)
  })

  it('三档规则与武戏规则都不再正面要求写身体细部', () => {
    const all = [
      ...Object.values(PROMPT_LEVEL_RULES).flat(),
      ...ACTION_GENRE_RULES
    ].join('\n')
    // 允许在「禁止/不写」语境里出现这些词，但不允许作为正面要求出现
    const positiveAsks = all
      .split('\n')
      .filter((line) => /细写|写清|写清动作工序|按蓄力|动作起势/.test(line) && !/不|禁止|不写/.test(line))
    for (const line of positiveAsks) {
      for (const w of BODY_DETAIL_WORDS) expect(line).not.toContain(w)
    }
    // detailed 档原来那句正面要求必须被替换
    expect(PROMPT_LEVEL_RULES.detailed[0]).not.toContain('手脚位置与力量传导顺序')
  })

  it('buildPerformanceGuide / buildVisualRewriteRequest / buildStoryboardRequest 注入的是新规则', () => {
    const guide = buildPerformanceGuide({ level: 'detailed', genre: 'action' })
    expect(guide).toContain('画面重心仍在面部与视线')
    expect(guide).not.toContain('手脚位置与力量传导顺序')

    const req = buildVisualRewriteRequest({
      level: 'emotion',
      genre: 'drama',
      shots: [{ no: 1, size: '近景', camera: '固定', visual: '看向前方', line: null, speaker: null }]
    })
    expect(req.system).toBe(VISUAL_REWRITE_SYSTEM)

    const sb = buildStoryboardRequest(
      { docType: 'prose', characters: [], scenes: [], dialogue: [], suggestions: [] } as never
    )
    expect(sb.system).toContain(STORYBOARD_SYSTEM)
    expect(sb.system).toContain(DRAMA_STORYBOARD_RULES)
  })

  it('不往最终提示词里加「头部完整入画」这类补偿性约束句', () => {
    const joined = [
      VISUAL_REWRITE_SYSTEM,
      STORYBOARD_SYSTEM,
      DRAMA_STORYBOARD_RULES,
      STORYBOARD_COMPRESS_SYSTEM,
      ...Object.values(PROMPT_LEVEL_RULES).flat(),
      ...ACTION_GENRE_RULES
    ].join('\n')
    expect(joined).not.toContain('头部完整入画')
    expect(joined).not.toContain('头顶留边')
  })
})
