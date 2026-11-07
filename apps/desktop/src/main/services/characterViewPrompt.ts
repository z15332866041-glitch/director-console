/**
 * 角色人设图（设定图）的提示词模板。
 * 提示词只在这个常量模块里维护：UI、IPC、服务层都不写死文案，改词只改这里。
 */

import type { StorySetting } from '@dc/contracts'
import {
  buildStorySettingPrompt,
  ethnicityConstraint,
  hasEthnicityConstraint,
  resolveStorySetting
} from './storySetting'

export type CharacterViewVariant = 'sheet'

export const CHARACTER_VIEW_VARIANTS: readonly CharacterViewVariant[] = ['sheet']

/** 目标尺寸：竖版 2:3（1024×1536）。供应商不支持该尺寸时回退到 2:3 比例参数。 */
export const CHARACTER_SHEET_SIZE = '1024x1536'
export const CHARACTER_SHEET_RATIO = '2:3'

/** 按钮/提示用的短标签，UI 只引用这里，避免各处各写一套说法 */
export const CHARACTER_VIEW_LABELS: Record<CharacterViewVariant, string> = {
  sheet: '角色设定图'
}

/**
 * 角色设定图（单张竖版 2:3，上下两半）：
 * 上半 = 同一角色面部大特写（正脸 / 中性表情 / 五官清晰 / 白底）；
 * 下半 = 同一角色正面 / 侧面 / 背面三视图全身（等距排列 / 白底）。
 * 上下必须是同一个人的年龄、发型、发色、脸型、服装，画面不含文字水印边框。
 */
export const CHARACTER_VIEW_TEMPLATES: Record<CharacterViewVariant, string> = {
  sheet: [
    '竖版 2:3 角色设定图，上下各占一半，两半内容不重叠。',
    '上半：面部特写，正脸，中性表情，完整头部与肩部，五官结构清晰，纯白底。',
    '下半：正面、侧面、背面三视图，全身立绘完整包含双足，三个视角等距排列、大小一致，站姿自然，纯白底。',
    '人物按以下结构绘制：年龄与族裔；脸型与下颌线；肤色与皮肉质感；发型与发色；眉形、眼型、瞳色与目光；常态表情；服装材质、剪裁与细节；腰带配饰与随身物品；手部姿态；鞋靴；衣物的使用痕迹。',
    '上下两半的体型、服装、肤色、姿态一致。画面不含文字、水印、边框。'
  ].join('')
}

const IMPORTANCE_TEXT: Record<string, string> = {
  lead: '主角',
  support: '配角',
  npc: '群众角色'
}

export interface CharacterViewPromptInput {
  name: string
  variant: CharacterViewVariant
  aliases?: string[]
  importance?: string
  /** character.appearance：抽取或手填的外形提示词，优先于模板默认描述 */
  appearance?: string
  /** 项目级故事设定：年代 / 国家 / 地域，拼在提示词最前面 */
  setting?: StorySetting
  /** 是否带了参考图：决定提示词要求「保持一致」还是「按设定构建」 */
  hasReferences?: boolean
}

/** NPC 没填外形时也要有区分度：至少要求与同剧其他 NPC 明显不同。 */
const NPC_DIFFERENTIATION = '该角色是群众角色，请给出独立的长相、年龄、脸型、体型、发型与服装，和其他 NPC 明显区分。'

/** 审核误判时的最小可用提示词：去掉设定/族裔/参考约束，只保留构图与外形。 */
export function buildSafeSheetPrompt(name: string, appearance?: string): string {
  const look = (appearance ?? '').trim()
  return `${name}角色设定图，上半面部特写，下半身体三视图，白底。${look}`
}

/** 拼接最终提示词：故事设定 + 模板 + 角色名/别名/定位 + 外形 + 参考图约束。 */
export function buildCharacterViewPrompt(input: CharacterViewPromptInput): string {
  const setting = resolveStorySetting(input.setting)
  const ethnicity = ethnicityConstraint(setting)
  const aliases = (input.aliases ?? []).map((a) => a.trim()).filter(Boolean)
  const who = aliases.length ? `「${input.name}」（别名：${aliases.join('、')}）` : `「${input.name}」`
  const role = IMPORTANCE_TEXT[input.importance ?? ''] ?? ''
  const appearance = (input.appearance ?? '').trim()
  // 手改的外形可能没写族裔，这里补一句，避免只靠设定行约束
  const ethnicitySuffix = hasEthnicityConstraint(appearance, setting) ? '' : `（族裔/国家：${ethnicity}）`
  const appearanceLine = appearance
    ? `角色外形：${appearance}${ethnicitySuffix}。`
    : input.importance === 'npc'
      ? `角色外形：${ethnicity}，${NPC_DIFFERENTIATION}`
      : `角色外形：${ethnicity}。`
  return [
    // 故事设定放最前面：即使 appearance 没写，也不允许生成外国人脸
    buildStorySettingPrompt(setting),
    CHARACTER_VIEW_TEMPLATES[input.variant],
    `角色：${who}${role ? `，定位为${role}` : ''}。`,
    appearanceLine,
    input.hasReferences
      ? '参考图是该角色已有的形象，请保持面部特征、发型、服装与体型与参考图一致。'
      : '没有参考图时按角色设定构建形象，保持统一的写实短剧人物风格。'
  ].join('')
}
