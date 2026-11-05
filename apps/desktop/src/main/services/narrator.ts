import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { NARRATOR_ALIASES, NARRATOR_NAME } from '@dc/core'

export interface NarratorRow {
  id: string
  name: string
  aliases: string[]
  /** 「旁白使用主角音色」 */
  useLead: boolean
}

function parseAliases(raw: unknown): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : []
  } catch {
    return []
  }
}

function toRow(row: Record<string, unknown>): NarratorRow {
  return {
    id: String(row['id']),
    name: String(row['name']),
    aliases: parseAliases(row['aliases']),
    useLead: Number(row['narrator_use_lead'] ?? 0) === 1
  }
}

/** 读旁白条目；没有就返回 null（不会创建）。 */
export function readNarrator(db: DatabaseSync): NarratorRow | null {
  const row = db
    .prepare('SELECT id, name, aliases, narrator_use_lead FROM character WHERE is_narrator = 1 ORDER BY rowid LIMIT 1')
    .get() as Record<string, unknown> | undefined
  return row ? toRow(row) : null
}

/**
 * 幂等保证「每个项目固定一条旁白」：
 * - 没有 → 插入 is_narrator=1 的「旁白」，默认带叙述者别名；
 * - 旧项目里已有同名角色（例如从 speaker 补齐的）→ 原地转正，不重复插入；
 * - 已有旁白 → 原样返回。
 * 由项目新建/打开和角色列表调用，唯一索引兜底。
 */
export function ensureNarrator(db: DatabaseSync): NarratorRow | null {
  const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
  if (!project) return null

  const flagged = readNarrator(db)
  if (flagged) return flagged

  const existing = db
    .prepare('SELECT id FROM character WHERE project_id = ? AND name = ?')
    .get(project.id, NARRATOR_NAME) as { id: string } | undefined
  if (existing) {
    db.prepare('UPDATE character SET is_narrator = 1 WHERE id = ?').run(existing.id)
    return readNarrator(db)
  }

  db.prepare(
    'INSERT INTO character (id, project_id, name, aliases, importance, is_narrator) VALUES (?, ?, ?, ?, ?, 1)'
  ).run(randomUUID(), project.id, NARRATOR_NAME, JSON.stringify(NARRATOR_ALIASES), 'support')
  return readNarrator(db)
}

/** 设置「旁白使用主角音色」；旁白不存在时先补一条。 */
export function setNarratorUseLead(db: DatabaseSync, useLead: boolean): NarratorRow | null {
  const narrator = ensureNarrator(db)
  if (!narrator) return null
  db.prepare('UPDATE character SET narrator_use_lead = ? WHERE id = ?').run(useLead ? 1 : 0, narrator.id)
  return readNarrator(db)
}
