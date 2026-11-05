import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { commitAll } from './workspaceService'

export type CharacterImportance = 'lead' | 'support' | 'npc'

export interface CharacterRow {
  id: string
  name: string
  aliases: string[]
  importance: CharacterImportance
  /** 外形提示词（剧本抽取生成 / 手动编辑）：生成角色设定图时优先使用 */
  appearance: string | null
  notes: string | null
  stats: { segments: number; shots: number; lines: number }
  samples: { id: string; path: string; durationSec: number; isLead: boolean; priority: number }[]
}

export interface CharacterService {
  list(input: { projectPath: string }): CharacterRow[]
  upsert(input: {
    projectPath: string
    name: string
    importance?: CharacterImportance
    aliases?: string[]
    appearance?: string
    notes?: string
  }): CharacterRow
  setImportance(input: { projectPath: string; name: string; importance: CharacterImportance }): CharacterRow
  remove(input: { projectPath: string; id: string }): void
}

function dbOf(db: DatabaseSync | null): DatabaseSync {
  if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
  return db
}

function parseAliases(raw: string | null): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}

export function createCharacterService(deps: { getDb: (path: string) => DatabaseSync | null }): CharacterService {
  function seed(projectPath: string, db: DatabaseSync): void {
    // 从现有说话人、音色样本、抽取结果补齐角色库，重要度默认按是否有 is_lead 样本推断
    const names = new Set<string>()
    for (const r of db.prepare("SELECT DISTINCT speaker FROM shot WHERE speaker IS NOT NULL AND speaker <> ''").all() as {
      speaker: string
    }[]) {
      names.add(r.speaker)
    }
    for (const r of db.prepare('SELECT character_id, MAX(is_lead) AS lead FROM voice_profile GROUP BY character_id').all() as {
      character_id: string
      lead: number
    }[]) {
      names.add(r.character_id)
      const exists = db.prepare('SELECT id FROM character WHERE name = ?').get(r.character_id) as { id: string } | undefined
      if (!exists) {
        db.prepare('INSERT INTO character (id, project_id, name, importance, aliases) VALUES (?, ?, ?, ?, ?)').run(
          randomUUID(),
          db.prepare('SELECT id FROM project LIMIT 1').get() ? (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id : '',
          r.character_id,
          r.lead ? 'lead' : 'support',
          '[]'
        )
      }
    }
    const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
    if (!project) return
    for (const name of names) {
      const exists = db.prepare('SELECT id FROM character WHERE name = ?').get(name) as { id: string } | undefined
      if (!exists) {
        db.prepare('INSERT INTO character (id, project_id, name, importance, aliases) VALUES (?, ?, ?, ?, ?)').run(
          randomUUID(),
          project.id,
          name,
          'support',
          '[]'
        )
      }
    }
    void projectPath
  }

  function rowOf(projectPath: string, db: DatabaseSync, name: string): CharacterRow {
    const c = db
      .prepare('SELECT id, name, aliases, importance, appearance, notes FROM character WHERE name = ?')
      .get(name) as
      | { id: string; name: string; aliases: string | null; importance: string; appearance: string | null; notes: string | null }
      | undefined
    if (!c) throw appError('validate', 'NOT_FOUND', `找不到角色：${name}`)
    const shots = db
      .prepare('SELECT COUNT(*) AS c, COUNT(DISTINCT segment_id) AS segs FROM shot WHERE speaker = ?')
      .get(name) as { c: number; segs: number }
    const lines = db.prepare("SELECT COUNT(*) AS c FROM shot WHERE speaker = ? AND line IS NOT NULL AND line <> ''").get(name) as {
      c: number
    }
    const samples = db
      .prepare('SELECT id, sample_path, duration_s, is_lead, priority FROM voice_profile WHERE character_id = ? ORDER BY is_lead DESC, priority')
      .all(name) as { id: string; sample_path: string | null; duration_s: number | null; is_lead: number; priority: number }[]
    return {
      id: c.id,
      name: c.name,
      aliases: parseAliases(c.aliases),
      importance: (c.importance as CharacterImportance) ?? 'support',
      appearance: c.appearance,
      notes: c.notes,
      stats: { segments: Number(shots.segs), shots: Number(shots.c), lines: Number(lines.c) },
      samples: samples
        .filter((s) => s.sample_path)
        .map((s) => ({
          id: s.id,
          path: String(s.sample_path),
          durationSec: Number(s.duration_s ?? 0),
          isLead: Number(s.is_lead) === 1,
          priority: Number(s.priority ?? 99)
        }))
    }
  }

  return {
    list({ projectPath }) {
      const db = dbOf(deps.getDb(projectPath))
      seed(projectPath, db)
      const rows = db.prepare('SELECT name FROM character ORDER BY name').all() as { name: string }[]
      return rows.map((r) => rowOf(projectPath, db, r.name))
    },

    upsert({ projectPath, name, importance, aliases, appearance, notes }) {
      const db = dbOf(deps.getDb(projectPath))
      const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!project) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const exists = db.prepare('SELECT id FROM character WHERE name = ?').get(name) as { id: string } | undefined
      if (exists) {
        db.prepare(
          'UPDATE character SET importance = COALESCE(?, importance), aliases = COALESCE(?, aliases), appearance = COALESCE(?, appearance), notes = COALESCE(?, notes) WHERE id = ?'
        ).run(
          importance ?? null,
          aliases ? JSON.stringify(aliases) : null,
          appearance ?? null,
          notes ?? null,
          exists.id
        )
      } else {
        db.prepare(
          'INSERT INTO character (id, project_id, name, aliases, importance, appearance, notes) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).run(
          randomUUID(),
          project.id,
          name,
          JSON.stringify(aliases ?? []),
          importance ?? 'support',
          appearance ?? null,
          notes ?? null
        )
      }
      commitAll(projectPath, `[④角色] 保存: ${name}${importance ? ` (${importance})` : ''}`)
      return rowOf(projectPath, db, name)
    },

    setImportance({ projectPath, name, importance }) {
      const db = dbOf(deps.getDb(projectPath))
      const exists = db.prepare('SELECT id FROM character WHERE name = ?').get(name) as { id: string } | undefined
      if (!exists) throw appError('validate', 'NOT_FOUND', `找不到角色：${name}`)
      db.prepare('UPDATE character SET importance = ? WHERE id = ?').run(importance, exists.id)
      commitAll(projectPath, `[④角色] 重要度: ${name} → ${importance}`)
      return rowOf(projectPath, db, name)
    },

    remove({ projectPath, id }) {
      const db = dbOf(deps.getDb(projectPath))
      db.prepare('DELETE FROM character WHERE id = ?').run(id)
      commitAll(projectPath, `[④角色] 删除: ${id}`)
    }
  }
}

export interface ExtractedCharacterInput {
  name: string
  aliases?: string[]
  appearance?: string
}

/**
 * 把剧本抽取里的角色写回角色表：已有角色只补别名 / 外形（不动用户选的重要度），
 * 没有的角色按配角插入。返回写入条数，供 saveExtraction 汇报。
 */
export function applyExtractedCharacters(db: DatabaseSync, characters: ExtractedCharacterInput[]): number {
  const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
  if (!project) return 0
  let written = 0
  for (const c of characters) {
    const name = String(c.name ?? '').trim()
    if (!name) continue
    const aliases = Array.isArray(c.aliases)
      ? c.aliases.map((a) => String(a).trim()).filter(Boolean)
      : []
    const appearance = typeof c.appearance === 'string' ? c.appearance.trim() : ''
    const existing = db.prepare('SELECT id FROM character WHERE name = ?').get(name) as { id: string } | undefined
    if (existing) {
      db.prepare(
        'UPDATE character SET aliases = COALESCE(?, aliases), appearance = COALESCE(?, appearance) WHERE id = ?'
      ).run(aliases.length ? JSON.stringify(aliases) : null, appearance || null, existing.id)
    } else {
      db.prepare(
        'INSERT INTO character (id, project_id, name, aliases, importance, appearance) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(randomUUID(), project.id, name, JSON.stringify(aliases), 'support', appearance || null)
    }
    written++
  }
  return written
}
