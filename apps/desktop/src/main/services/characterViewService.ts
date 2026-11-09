import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { CHARACTER_SHEET_RATIO, CHARACTER_SHEET_SIZE, buildCharacterViewPrompt, buildSafeSheetPrompt } from './characterViewPrompt'
import { readStorySetting, readStoryStyle } from './storySetting'
import type { CharacterViewVariant } from './characterViewPrompt'
import type { ImageGenProvider, ImageGenerateResult, ImageService } from './imageService'

export interface CharacterViewInput {
  projectPath: string
  /** 角色名（与 character 表 / asset(character) 的 name 一致） */
  name: string
  variant: CharacterViewVariant
  /** 用户额外勾选/选择的参考图（项目相对或绝对路径） */
  references?: string[]
  /** 生成时所在的集：只用于用量台账归属，角色资产全剧共享 */
  episodeId?: string
  provider: ImageGenProvider
}

export interface CharacterViewService {
  generate(input: CharacterViewInput): Promise<ImageGenerateResult>
}

interface CharacterRow {
  name: string
  aliases: string | null
  importance: string | null
  appearance: string | null
  is_narrator: number
}



function parseJsonArray<T>(raw: string | null): T[] {
  if (!raw) return []
  try {
    const value = JSON.parse(raw) as unknown
    return Array.isArray(value) ? (value as T[]) : []
  } catch {
    return []
  }
}

/**
 * 角色库「生成角色设定图」：
 * 读 character 表补别名/定位/外形提示词；默认是纯文生图重新抽卡，
 * 只有用户手动附加参考图时才走图生图。
 */
export function createCharacterViewService(deps: {
  getDb: (path: string) => DatabaseSync | null
  images: ImageService
}): CharacterViewService {

  return {
    async generate({ projectPath, name, variant, references, episodeId, provider }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const character = db
        .prepare('SELECT name, aliases, importance, appearance, is_narrator FROM character WHERE name = ?')
        .get(name) as CharacterRow | undefined
      if (!character) throw appError('validate', 'NOT_FOUND', `找不到角色：${name}`)
      // 旁白只给音色，不出人设图
      if (Number(character.is_narrator) === 1) {
        throw appError('validate', 'VALIDATION', '旁白不出人设图，只绑音色')
      }

      const aliases = parseJsonArray<string>(character.aliases)
      // 项目级故事设定（年代/国家/地域）：每次生图都现读，用户改完立即生效
      const setting = readStorySetting(db)
      const style = readStoryStyle(db)
      const explicit = (references ?? []).map((r) => r.trim()).filter(Boolean)
      // 重新抽卡：默认不带任何参考图；只有用户手动勾选/导入的才作为图生图参考
      const merged = explicit.filter((ref, i, all) => all.indexOf(ref) === i)
      const basePrompt = buildCharacterViewPrompt({
        name: character.name,
        variant,
        aliases,
        importance: character.importance ?? 'support',
        appearance: character.appearance ?? '',
        setting,
        hasReferences: merged.length > 0
      })
      // 全剧风格只进生图链路：拼在最前面，风格参考图排在最后
      const prompt = style ? `${style.prompt}\n${basePrompt}` : basePrompt
      if (style?.referencePath && !merged.includes(style.referencePath)) merged.push(style.referencePath)

      const request = {
        projectPath,
        kind: 'character' as const,
        name: character.name,
        references: merged,
        size: CHARACTER_SHEET_SIZE,
        ratio: CHARACTER_SHEET_RATIO,
        ...(episodeId ? { episodeId } : {}),
        provider
      }
      try {
        return await deps.images.generate({ ...request, prompt })
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e)
        // 平台内容审核偶发误判：用最小提示词再试一次
        if (!/400|content_policy|无法生成该内容/.test(text)) throw e
        return deps.images.generate({
          ...request,
          prompt: buildSafeSheetPrompt(character.name, character.appearance ?? '')
        })
      }
    }
  }
}
