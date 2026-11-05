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
    '竖版 2:3 角色设定图，画面从中间 1/2 处水平分开：上、下各占一半，两半内容不重叠。',
    '上半：同一角色的面部大特写，正脸朝向镜头，中性表情，五官清晰完整，能看到完整头部与肩部，纯白底。',
    '下半：同一角色正面、侧面、背面三视图全身，三个视角从左到右等距排列、大小一致，站姿自然，纯白底。',
    '上下两半必须是同一个人：年龄、发型、发色、脸型、服装完全一致，人物比例一致，不要画成两个人。',
    '纯白背景，柔和均匀的光照，不要场景、不要背景道具、不要投影，不要分栏线与画框；',
    '画面中不含任何文字、水印、标注或边框。'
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
const NPC_DIFFERENTIATION = '该角色是群众角色，年龄、脸型、体型、发型、服装要与其他 NPC 明显区分，不要共用同一张脸。'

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
      ? '参考图是同一角色的既有形象，请保持面部特征、发型、服装与体型与参考图一致，不要改换人物。'
      : '没有参考图时按角色设定构建形象，保持统一的写实短剧人物风格。'
  ].join('')
}
