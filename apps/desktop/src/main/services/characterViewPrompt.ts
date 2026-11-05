/**
 * 角色人设图（三视图 / 面部特写）的提示词模板。
 * 提示词只在这个常量模块里维护：UI、IPC、服务层都不写死文案，改词只改这里。
 */

export type CharacterViewVariant = 'turnaround' | 'portrait'

export const CHARACTER_VIEW_VARIANTS: readonly CharacterViewVariant[] = ['turnaround', 'portrait']

/** 按钮/提示用的短标签，UI 只引用这里，避免各处各写一套说法 */
export const CHARACTER_VIEW_LABELS: Record<CharacterViewVariant, string> = {
  turnaround: '三视图',
  portrait: '面部特写'
}

/**
 * 三视图：同一角色正面 / 左侧面 / 背面全身，白底，服装发型一致，不含文字。
 * 面部特写：同一角色正脸、中性表情、五官清晰，白底。
 */
export const CHARACTER_VIEW_TEMPLATES: Record<CharacterViewVariant, string> = {
  turnaround: [
    '同一角色的三视图角色设定图：从左到右依次为正面全身、左侧面全身、背面全身三个视角，',
    '同一角色、同一套服装、同一发型，站姿自然，三视图人物比例一致。',
    '纯白底，柔和均匀的光照，不要场景、不要背景道具、不要投影，',
    '画面中不含任何文字、水印、标注、分栏线或边框。'
  ].join(''),
  portrait: [
    '同一角色的面部特写：正脸朝向镜头，中性表情，五官清晰完整，能看到完整的头部与肩部，皮肤与发丝细节真实。',
    '纯白底，柔和均匀的面部光照，不要场景、不要背景道具，',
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
  /** 是否带了参考图：决定提示词要求「保持一致」还是「按设定构建」 */
  hasReferences?: boolean
}

/** 拼接最终提示词：模板 + 角色名/别名/定位 + 参考图约束。 */
export function buildCharacterViewPrompt(input: CharacterViewPromptInput): string {
  const aliases = (input.aliases ?? []).map((a) => a.trim()).filter(Boolean)
  const who = aliases.length ? `「${input.name}」（别名：${aliases.join('、')}）` : `「${input.name}」`
  const role = IMPORTANCE_TEXT[input.importance ?? ''] ?? ''
  return [
    CHARACTER_VIEW_TEMPLATES[input.variant],
    `角色：${who}${role ? `，定位为${role}` : ''}。`,
    input.hasReferences
      ? '参考图是同一角色的既有形象，请保持面部特征、发型、服装与体型与参考图一致，不要改换人物。'
      : '没有参考图时按角色设定构建形象，保持统一的写实短剧人物风格。'
  ].join('')
}
