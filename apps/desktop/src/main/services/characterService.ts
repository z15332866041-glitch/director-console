import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { isNarratorSpeaker, NARRATOR_NAME } from '@dc/core'
import { commitAll } from './workspaceService'
import { ensureNarrator, readNarrator, setNarratorUseLead } from './narrator'

export type CharacterImportance = 'lead' | 'support' | 'npc'

export interface CharacterRow {
  id: string
  name: string
  aliases: string[]
  importance: CharacterImportance
  /** 外形提示词（剧本抽取生成 / 手动编辑）：生成角色设定图时优先使用 */
  appearance: string | null
  notes: string | null
  /** 固定「旁白」条目：只给音色，不出人设图、不参与 NPC 批量/参考图/cast */
  isNarrator: boolean
  /** 旁白专用：「旁白使用主角音色」 */
  narratorUseLead: boolean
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
  setNarratorUseLead(input: { projectPath: string; useLead: boolean }): CharacterRow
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
    const narrator = readNarrator(db)
    const narratorAliases = narrator?.aliases ?? []
    for (const r of db.prepare("SELECT DISTINCT speaker FROM shot WHERE speaker IS NOT NULL AND speaker <> ''").all() as {
      speaker: string
    }[]) {
      // 旁白 / 叙述者 / 画外音走固定旁白条目，不再单独生成角色
      if (isNarratorSpeaker(r.speaker, narratorAliases)) continue
      names.add(r.speaker)
    }
    for (const r of db.prepare('SELECT character_id, MAX(is_lead) AS lead FROM voice_profile GROUP BY character_id').all() as {
      character_id: string
      lead: number
    }[]) {
      if (isNarratorSpeaker(r.character_id, narratorAliases)) continue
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
      .prepare(
        'SELECT id, name, aliases, importance, appearance, notes, is_narrator, narrator_use_lead FROM character WHERE name = ?'
      )
      .get(name) as
      | {
          id: string
          name: string
          aliases: string | null
          importance: string
          appearance: string | null
          notes: string | null
          is_narrator: number
          narrator_use_lead: number
        }
      | undefined
    if (!c) throw appError('validate', 'NOT_FOUND', `找不到角色：${name}`)
    const isNarrator = Number(c.is_narrator) === 1
    const aliases = parseAliases(c.aliases)
    // 旁白台词可能记在「叙述者 / 画外音」等别名下，统计时一并算上
    const speakerNames = isNarrator ? [c.name, ...aliases] : [c.name]
    const placeholders = speakerNames.map(() => '?').join(', ')
    const shots = db
      .prepare(`SELECT COUNT(*) AS c, COUNT(DISTINCT segment_id) AS segs FROM shot WHERE speaker IN (${placeholders})`)
      .get(...speakerNames) as { c: number; segs: number }
    const lines = db
      .prepare(`SELECT COUNT(*) AS c FROM shot WHERE speaker IN (${placeholders}) AND line IS NOT NULL AND line <> ''`)
      .get(...speakerNames) as { c: number }
    const samples = db
      .prepare('SELECT id, sample_path, duration_s, is_lead, priority FROM voice_profile WHERE character_id = ? ORDER BY is_lead DESC, priority')
      .all(name) as { id: string; sample_path: string | null; duration_s: number | null; is_lead: number; priority: number }[]
    return {
      id: c.id,
      name: c.name,
      aliases,
      importance: (c.importance as CharacterImportance) ?? 'support',
      appearance: c.appearance,
      notes: c.notes,
      isNarrator,
      narratorUseLead: Number(c.narrator_use_lead) === 1,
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
      // 旁白先补上（幂等），再补其余角色，保证每个项目恰好一条且置顶
      ensureNarrator(db)
      seed(projectPath, db)
      const rows = db.prepare('SELECT name FROM character ORDER BY is_narrator DESC, name').all() as { name: string }[]
      return rows.map((r) => rowOf(projectPath, db, r.name))
    },

    upsert({ projectPath, name, importance, aliases, appearance, notes }) {
      const db = dbOf(deps.getDb(projectPath))
      const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!project) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const exists = db.prepare('SELECT id, is_narrator FROM character WHERE name = ?').get(name) as
        | { id: string; is_narrator: number }
        | undefined
      const narrator = exists ? Number(exists.is_narrator) === 1 : name === NARRATOR_NAME
      if (narrator) {
        // 旁白是固定条目：只允许补别名 / 备注，重要度与外形不受 upsert 影响
        if (exists) {
          db.prepare('UPDATE character SET aliases = COALESCE(?, aliases), notes = COALESCE(?, notes) WHERE id = ?').run(
            aliases ? JSON.stringify(aliases) : null,
            notes ?? null,
            exists.id
          )
        } else {
          db.prepare(
            'INSERT INTO character (id, project_id, name, aliases, importance, is_narrator) VALUES (?, ?, ?, ?, ?, 1)'
          ).run(randomUUID(), project.id, name, JSON.stringify(aliases ?? []), 'support')
        }
      } else if (exists) {
        db.prepare(
          'UPDATE character SET importance = COALESCE(?, importance), aliases = COALESCE(?, aliases), appearance = COALESCE(?, appearance), notes = COALESCE(?, notes) WHERE id = ?'
        ).run(importance ?? null, aliases ? JSON.stringify(aliases) : null, appearance ?? null, notes ?? null, exists.id)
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
      commitAll(projectPath, `[④角色] 保存: ${name}${importance && !narrator ? ` (${importance})` : ''}`)
      return rowOf(projectPath, db, name)
    },

    setImportance({ projectPath, name, importance }) {
      const db = dbOf(deps.getDb(projectPath))
      const exists = db.prepare('SELECT id, is_narrator FROM character WHERE name = ?').get(name) as
        | { id: string; is_narrator: number }
        | undefined
      if (!exists) throw appError('validate', 'NOT_FOUND', `找不到角色：${name}`)
      if (Number(exists.is_narrator) === 1) return rowOf(projectPath, db, name)
      db.prepare('UPDATE character SET importance = ? WHERE id = ?').run(importance, exists.id)
      commitAll(projectPath, `[④角色] 重要度: ${name} → ${importance}`)
      return rowOf(projectPath, db, name)
    },

    setNarratorUseLead({ projectPath, useLead }) {
      const db = dbOf(deps.getDb(projectPath))
      const narrator = setNarratorUseLead(db, useLead)
      if (!narrator) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      commitAll(projectPath, `[④角色] 旁白使用主角音色: ${useLead ? '开' : '关'}`)
      return rowOf(projectPath, db, narrator.name)
    },

    remove({ projectPath, id }) {
      const db = dbOf(deps.getDb(projectPath))
      const target = db.prepare('SELECT is_narrator FROM character WHERE id = ?').get(id) as
        | { is_narrator: number }
        | undefined
      if (target && Number(target.is_narrator) === 1) {
        throw appError('validate', 'VALIDATION', '旁白是固定条目，不能删除')
      }
      db.prepare('DELETE FROM character WHERE id = ?').run(id)
      commitAll(projectPath, `[④角色] 删除: ${id}`)
    }
  }
}

export interface ExtractedCharacterInput {
  name: string
  aliases?: string[]
  appearance?: string
  voicePrompt?: string
  voicePreview?: string
}

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || !value.trim()
}

/**
 * 把剧本抽取里的角色写回角色表：已有角色只补别名 / 外形（不动用户选的重要度），
 * 没有的角色按配角插入。返回写入条数，供 saveExtraction 汇报。
 * 音色提示词与试听文本只在空值时补，绝不覆盖用户手改。
 */
export function applyExtractedCharacters(db: DatabaseSync, characters: ExtractedCharacterInput[]): number {
  const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
  if (!project) return 0
  const narrator = ensureNarrator(db)
  const narratorNames = new Set<string>([NARRATOR_NAME, ...(narrator?.aliases ?? [])])
  let written = 0
  for (const c of characters) {
    const name = String(c.name ?? '').trim()
    if (!name) continue
    const aliases = Array.isArray(c.aliases)
      ? c.aliases.map((a) => String(a).trim()).filter(Boolean)
      : []
    const appearance = typeof c.appearance === 'string' ? c.appearance.trim() : ''
    const voicePrompt = typeof c.voicePrompt === 'string' ? c.voicePrompt.trim() : ''
    const voicePreview = typeof c.voicePreview === 'string' ? c.voicePreview.trim() : ''
    // 旁白（含抽取出的叙述者/画外音）只补别名与音色，不写外形、不单独建角色
    if (narrator && (narratorNames.has(name) || isNarratorSpeaker(name, [...narratorNames]))) {
      const merged = [...new Set([...narrator.aliases, name, ...aliases])].filter((a) => a && a !== NARRATOR_NAME)
      if (merged.length) {
        db.prepare('UPDATE character SET aliases = ? WHERE id = ?').run(JSON.stringify(merged), narrator.id)
        narrator.aliases = merged
      }
      fillVoiceFields(db, narrator.id, voicePrompt, voicePreview)
      written++
      continue
    }
    const existing = db.prepare('SELECT id FROM character WHERE name = ?').get(name) as { id: string } | undefined
    if (existing) {
      db.prepare(
        'UPDATE character SET aliases = COALESCE(?, aliases), appearance = COALESCE(?, appearance) WHERE id = ?'
      ).run(aliases.length ? JSON.stringify(aliases) : null, appearance || null, existing.id)
      fillVoiceFields(db, existing.id, voicePrompt, voicePreview)
    } else {
      db.prepare(
        'INSERT INTO character (id, project_id, name, aliases, importance, appearance, voice_prompt, voice_preview) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        randomUUID(),
        project.id,
        name,
        JSON.stringify(aliases),
        'support',
        appearance || null,
        voicePrompt || null,
        voicePreview || null
      )
    }
    written++
  }
  return written
}

/** 只补空值：用户手改过的音色提示词/试听文本一律保留。 */
function fillVoiceFields(db: DatabaseSync, id: string, voicePrompt: string, voicePreview: string): void {
  if (!voicePrompt && !voicePreview) return
  const current = db.prepare('SELECT voice_prompt, voice_preview FROM character WHERE id = ?').get(id) as
    | { voice_prompt: string | null; voice_preview: string | null }
    | undefined
  if (!current) return
  const nextPrompt = isBlank(current.voice_prompt) && voicePrompt ? voicePrompt : null
  const nextPreview = isBlank(current.voice_preview) && voicePreview ? voicePreview : null
  if (!nextPrompt && !nextPreview) return
  db.prepare('UPDATE character SET voice_prompt = COALESCE(?, voice_prompt), voice_preview = COALESCE(?, voice_preview) WHERE id = ?').run(
    nextPrompt,
    nextPreview,
    id
  )
}
