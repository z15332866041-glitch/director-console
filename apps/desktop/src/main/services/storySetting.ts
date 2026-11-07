import type { DatabaseSync } from 'node:sqlite'
import { StorySettingSchema, StoryStyleSchema, appError } from '@dc/contracts'
import type { StoryStyle } from '@dc/contracts'
import type { StorySetting } from '@dc/contracts'
import { commitAll } from './workspaceService'

/** 项目库 setting 表里的固定 key：value 存 StorySetting 的 JSON */
export const STORY_SETTING_KEY = 'story.setting'
/** 全剧风格：value 存 StoryStyle 的 JSON */
export const STORY_STYLE_KEY = 'story.style'

/** 旧项目没有 setting 时的安全默认：当代中国短剧 */
export const DEFAULT_STORY_ERA = '当代'
export const DEFAULT_STORY_COUNTRY = '中国'
export const DEFAULT_STORY_SETTING: StorySetting = { era: DEFAULT_STORY_ERA, country: DEFAULT_STORY_COUNTRY }

const EAST_ASIA_MARKERS = ['中国', '中华', '华人', '华裔', '日本', '韩国', '朝鲜', '蒙古']

function clean(value: string | undefined): string | undefined {
  const text = (value ?? '').trim()
  return text ? text : undefined
}

function isEastAsia(country: string): boolean {
  return EAST_ASIA_MARKERS.some((marker) => country.includes(marker))
}

/**
 * 读取项目库里存的原始设定；缺失、空值、坏 JSON 都返回 {}。
 * 只在需要区分「用户是否真的设置过」时用，展示/生图请用 readStorySetting。
 */
export function readStoredStorySetting(db: DatabaseSync): StorySetting {
  const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(STORY_SETTING_KEY) as
    | { value: string | null }
    | undefined
  if (!row?.value) return {}
  try {
    const parsed = StorySettingSchema.safeParse(JSON.parse(row.value))
    return parsed.success ? parsed.data : {}
  } catch {
    return {}
  }
}

/** 补默认值：没有年代/国家时回落到「当代 · 中国」，旧数据兼容。 */
export function resolveStorySetting(setting?: StorySetting | null): StorySetting {
  return {
    era: clean(setting?.era) ?? DEFAULT_STORY_ERA,
    country: clean(setting?.country) ?? DEFAULT_STORY_COUNTRY,
    ...(clean(setting?.region) ? { region: clean(setting?.region) } : {}),
    ...(clean(setting?.note) ? { note: clean(setting?.note) } : {})
  }
}

/** 读取项目全剧风格；没设置返回 null。 */
export function readStoryStyle(db: DatabaseSync): StoryStyle | null {
  const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(STORY_STYLE_KEY) as
    | { value: string | null }
    | undefined
  if (!row?.value) return null
  try {
    const parsed = StoryStyleSchema.safeParse(JSON.parse(row.value))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** 读取项目故事设定（已补默认值），characterViewService 用它拼提示词。 */
export function readStorySetting(db: DatabaseSync): StorySetting {
  return resolveStorySetting(readStoredStorySetting(db))
}

/** 设定里是否真的填了内容（旧数据/空对象视为没有）。 */
export function hasStorySettingContent(setting?: StorySetting | null): setting is StorySetting {
  if (!setting) return false
  return [setting.era, setting.country, setting.region, setting.note].some((value) => (value ?? '').trim().length > 0)
}

/** 写入项目 setting 表（不 commit，调用方决定何时提交）。 */
export function writeStorySetting(db: DatabaseSync, setting: StorySetting): StorySetting {
  const resolved = resolveStorySetting(StorySettingSchema.parse(setting))
  db.prepare(
    'INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(STORY_SETTING_KEY, JSON.stringify(resolved))
  return resolved
}

/** 展示用一行文本：1990年代 · 中国 · 北方小城（题材 note 不进这一行）。 */
export function formatStorySetting(setting?: StorySetting | null): string {
  const resolved = resolveStorySetting(setting)
  return [resolved.era, resolved.country, resolved.region].filter(Boolean).join(' · ')
}

/** 族裔/国家约束：中国项目默认「中国人，东亚面孔」。 */
export function ethnicityConstraint(setting?: StorySetting | null): string {
  const country = resolveStorySetting(setting).country ?? DEFAULT_STORY_COUNTRY
  if (country.includes('中国') || country.includes('中华') || country.includes('华人') || country.includes('华裔')) {
    return '中国人，东亚面孔'
  }
  return isEastAsia(country) ? `${country}人，东亚面孔` : `${country}人`
}

/** 外形提示词是否已经带了族裔/国家约束（抽取结果兜底用） */
export function hasEthnicityConstraint(appearance: string, setting?: StorySetting | null): boolean {
  const text = appearance.trim()
  if (!text) return false
  const country = resolveStorySetting(setting).country ?? DEFAULT_STORY_COUNTRY
  if (text.includes('中国') || text.includes('中华') || text.includes('华人') || text.includes('东亚')) return true
  if (country && text.includes(country)) return true
  return /亚洲面孔|东亚面孔|族裔/.test(text)
}

/** 生图提示词最前面的故事设定约束，任何角色（含 NPC）都不能绕过。 */
export function buildStorySettingPrompt(setting?: StorySetting | null): string {
  const resolved = resolveStorySetting(setting)
  const ethnicity = ethnicityConstraint(resolved)
  const isChina = ethnicity.startsWith('中国人')
  return [
    `故事设定：${formatStorySetting(resolved)}。`,
    `本片所有人物（含路人、保安、服务员等 NPC）均为${ethnicity}，面部、肤色、五官必须符合该族裔，`,
    `服装、发型、道具必须符合${resolved.era}${resolved.region ? `·${resolved.region}` : ''}的年代与地域特征，`,
    resolved.note ? `社会背景/题材：${resolved.note}。` : '',
    isChina ? '严格保持该族裔与年代设定。' : '族裔保持设定。'
  ].join('')
}

export interface StorySettingService {
  get(input: { projectPath: string }): StorySetting
  set(input: { projectPath: string; setting: StorySetting }): StorySetting
  getStyle(input: { projectPath: string }): StoryStyle | null
  setStyle(input: { projectPath: string; style: StoryStyle }): StoryStyle
}

export function createStorySettingService(deps: {
  getDb: (path: string) => DatabaseSync | null
}): StorySettingService {
  function dbOf(projectPath: string): DatabaseSync {
    const db = deps.getDb(projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  return {
    get({ projectPath }) {
      const db = deps.getDb(projectPath)
      // 没打开项目时给安全默认，不让角色页因此报错
      return db ? readStorySetting(db) : resolveStorySetting(null)
    },

    set({ projectPath, setting }) {
      const db = dbOf(projectPath)
      const resolved = writeStorySetting(db, setting)
      commitAll(projectPath, `[②剧本] 故事设定: ${formatStorySetting(resolved)}`)
      return resolved
    },

    getStyle({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return null
      const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(STORY_STYLE_KEY) as
        | { value: string | null }
        | undefined
      if (!row?.value) return null
      try {
        const parsed = StoryStyleSchema.safeParse(JSON.parse(row.value))
        return parsed.success ? parsed.data : null
      } catch {
        return null
      }
    },

    setStyle({ projectPath, style }) {
      const db = dbOf(projectPath)
      const parsed = StoryStyleSchema.parse(style)
      db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        STORY_STYLE_KEY,
        JSON.stringify(parsed)
      )
      commitAll(projectPath, `[②剧本] 全剧风格: ${parsed.name}`)
      return parsed
    }
  }
}
