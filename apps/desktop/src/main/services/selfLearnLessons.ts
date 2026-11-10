import type { DatabaseSync } from 'node:sqlite'

/** 自学习模式开关：'1' 开 / '0' 关（默认关，只能用户在界面主动打开）。 */
export const SELF_LEARN_ENABLED_KEY = 'selfLearn.enabled'
/** 已确认的优化经验：JSON 字符串数组，项目级累积。 */
export const SELF_LEARN_LESSONS_KEY = 'selfLearn.lessons'

/** 经验标题：注入 LLM system 时使用，测试与文案都依赖这句。 */
export const LESSONS_HEADER = '本项目已确认的优化经验（必须遵守）：'

/** 经验条目规范化：去首尾空白、压缩内部连续空白，便于稳定去重。 */
export function normalizeLesson(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** 解析经验数组；坏 JSON / 非数组按空处理，不让一条脏设置卡死生成链路。 */
export function parseLessons(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return []
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const text = normalizeLesson(item)
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

function readSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

function writeSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    value
  )
}

export function readSelfLearnEnabled(db: DatabaseSync): boolean {
  return readSetting(db, SELF_LEARN_ENABLED_KEY) === '1'
}

export function writeSelfLearnEnabled(db: DatabaseSync, enabled: boolean): void {
  writeSetting(db, SELF_LEARN_ENABLED_KEY, enabled ? '1' : '0')
}

export function readLessons(db: DatabaseSync): string[] {
  return parseLessons(readSetting(db, SELF_LEARN_LESSONS_KEY))
}

/** 覆盖写入经验（已去重）；返回实际落库的列表。 */
export function saveLessons(db: DatabaseSync, lessons: string[]): string[] {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const item of lessons) {
    const text = normalizeLesson(item)
    if (!text || seen.has(text)) continue
    seen.add(text)
    unique.push(text)
  }
  writeSetting(db, SELF_LEARN_LESSONS_KEY, JSON.stringify(unique))
  return unique
}

/** 追加经验：与已有条目去重；返回合并后的最新列表。 */
export function mergeLessons(existing: string[], additions: string[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of [...existing, ...additions]) {
    const text = normalizeLesson(item)
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

/** 生成 system 末尾的经验约束块；没有经验时返回空串。 */
export function lessonsSystemSuffix(lessons: string[]): string {
  const list = lessons.map(normalizeLesson).filter(Boolean)
  if (list.length === 0) return ''
  return `\n\n${LESSONS_HEADER}\n${list.map((item) => `- ${item}`).join('\n')}`
}

/** 在 system 提示末尾追加经验约束（不改模板文件、不硬编码经验内容）。 */
export function appendLessons(system: string, lessons: string[]): string {
  const suffix = lessonsSystemSuffix(lessons)
  return suffix ? `${system}${suffix}` : system
}
