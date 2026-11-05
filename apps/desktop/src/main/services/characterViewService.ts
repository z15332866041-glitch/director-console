import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { CHARACTER_SHEET_RATIO, CHARACTER_SHEET_SIZE, buildCharacterViewPrompt } from './characterViewPrompt'
import { readStorySetting } from './storySetting'
import type { CharacterViewVariant } from './characterViewPrompt'
import type { ImageGenProvider, ImageGenerateResult, ImageService } from './imageService'

/** 角色没人选附加参考图时，默认取该角色人设图的前 N 张 */
export const MAX_DEFAULT_CHARACTER_REFERENCES = 3

export interface CharacterViewInput {
  projectPath: string
  /** 角色名（与 character 表 / asset(character) 的 name 一致） */
  name: string
  variant: CharacterViewVariant
  /** 用户额外勾选/选择的参考图（项目相对或绝对路径） */
  references?: string[]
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

interface StoredImage {
  path: string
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
 * 读 character 表补别名/定位/外形提示词，读 asset(character) 的已有图当默认参考，
 * 再用集中维护的提示词模板调 imageService（kind=character，name=角色名）。
 */
export function createCharacterViewService(deps: {
  getDb: (path: string) => DatabaseSync | null
  images: ImageService
}): CharacterViewService {
  function defaultReferences(db: DatabaseSync, projectPath: string, name: string): string[] {
    const asset = db.prepare('SELECT images FROM asset WHERE kind = ? AND name = ?').get('character', name) as
      | { images: string | null }
      | undefined
    const images = parseJsonArray<StoredImage>(asset?.images ?? null)
    return images
      .map((img) => join(projectPath, img.path))
      .filter((file) => existsSync(file))
      .slice(0, MAX_DEFAULT_CHARACTER_REFERENCES)
  }

  return {
    async generate({ projectPath, name, variant, references, provider }) {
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
      const explicit = (references ?? []).map((r) => r.trim()).filter(Boolean)
      const defaults = defaultReferences(db, projectPath, character.name)
      // 去重与 9 张上限由 imageService 统一处理；这里只负责把两组参考图交下去
      const merged = [...explicit, ...defaults].filter((ref, i, all) => all.indexOf(ref) === i)
      const prompt = buildCharacterViewPrompt({
        name: character.name,
        variant,
        aliases,
        importance: character.importance ?? 'support',
        appearance: character.appearance ?? '',
        setting,
        hasReferences: merged.length > 0
      })

      return deps.images.generate({
        projectPath,
        prompt,
        kind: 'character',
        name: character.name,
        references: merged,
        size: CHARACTER_SHEET_SIZE,
        ratio: CHARACTER_SHEET_RATIO,
        provider
      })
    }
  }
}
