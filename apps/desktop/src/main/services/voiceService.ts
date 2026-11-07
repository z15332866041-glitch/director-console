import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptStructuredSchema } from '@dc/contracts'
import { commitAll } from './workspaceService'

export interface VoiceRow {
  id: string
  character: string
  samplePath: string | null
  durationSec: number | null
  isLead: boolean
  priority: number
  notes: string | null
}

export interface VoiceService {
  list(input: { projectPath: string }): { characters: string[]; samples: VoiceRow[] }
  add(input: {
    projectPath: string
    character: string
    sourcePath: string
    durationSec: number
    isLead?: boolean
    priority?: number
    notes?: string
  }): VoiceRow
  update(input: { projectPath: string; id: string; isLead?: boolean; priority?: number; notes?: string }): VoiceRow
  remove(input: { projectPath: string; id: string }): { removed: boolean }
}

function row(r: Record<string, unknown>): VoiceRow {
  return {
    id: String(r['id']),
    character: String(r['character_id']),
    samplePath: (r['sample_path'] as string | null) ?? null,
    durationSec: r['duration_s'] === null ? null : Number(r['duration_s']),
    isLead: Number(r['is_lead']) === 1,
    priority: Number(r['priority']),
    notes: (r['notes'] as string | null) ?? null
  }
}

export function createVoiceService(deps: { getDb: (path: string) => DatabaseSync | null }): VoiceService {
  function dbOf(projectPath: string): DatabaseSync {
    const db = deps.getDb(projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  return {
    list({ projectPath }) {
      const db = dbOf(projectPath)
      const rows = db.prepare('SELECT * FROM voice_profile ORDER BY priority, character_id').all() as Record<string, unknown>[]
      const chars = new Set<string>()
      const doc = db
        .prepare('SELECT structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid DESC LIMIT 1')
        .get() as { structured: string } | undefined
      if (doc) {
        try {
          const ex = ScriptStructuredSchema.parse(JSON.parse(doc.structured)).extraction
          for (const c of ex?.characters ?? []) chars.add(c.name)
          for (const d of ex?.dialogue ?? []) if (d.speaker && d.speaker !== '未知') chars.add(d.speaker)
        } catch {
          /* ignore */
        }
      }
      for (const r of rows) chars.add(String(r['character_id']))
      return { characters: [...chars], samples: rows.map(row) }
    },

    add({ projectPath, character, sourcePath, durationSec, isLead, priority, notes }) {
      const db = dbOf(projectPath)
      if (!character.trim()) throw appError('validate', 'VALIDATION', '角色名不能为空')
      if (!(durationSec >= 2 && durationSec <= 15)) throw appError('validate', 'VALIDATION', '样本时长需在 2–15s')
      if (!existsSync(sourcePath)) throw appError('validate', 'VALIDATION', `找不到音频文件：${sourcePath}`)
      const dir = join(projectPath, '资产', '音色')
      mkdirSync(dir, { recursive: true })
      const safe = character.replace(/[\\/:*?"<>|]/g, '_')
      const ext = extname(sourcePath) || '.wav'
      const rel = join('资产', '音色', `${safe}-${durationSec}s-${Date.now()}${ext}`)
      copyFileSync(sourcePath, join(projectPath, rel))
      const id = randomUUID()
      db.prepare(
        'INSERT INTO voice_profile (id, project_id, character_id, priority, is_lead, sample_path, duration_s, source, notes) VALUES (?, (SELECT id FROM project LIMIT 1), ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, character.trim(), priority ?? (isLead ? 1 : 9), isLead ? 1 : 0, rel, durationSec, basename(sourcePath), notes ?? null)
      commitAll(projectPath, `[⑩音色] 绑定 ${character} ${durationSec}s 样本`)
      const r = db.prepare('SELECT * FROM voice_profile WHERE id = ?').get(id) as Record<string, unknown>
      return row(r)
    },

    update({ projectPath, id, isLead, priority, notes }) {
      const db = dbOf(projectPath)
      if (isLead !== undefined) db.prepare('UPDATE voice_profile SET is_lead = ? WHERE id = ?').run(isLead ? 1 : 0, id)
      if (priority !== undefined) db.prepare('UPDATE voice_profile SET priority = ? WHERE id = ?').run(priority, id)
      if (notes !== undefined) db.prepare('UPDATE voice_profile SET notes = ? WHERE id = ?').run(notes, id)
      const r = db.prepare('SELECT * FROM voice_profile WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!r) throw appError('validate', 'NOT_FOUND', '样本不存在')
      commitAll(projectPath, `[⑩音色] 更新 ${String(r['character_id'])}`)
      return row(r)
    },

    remove({ projectPath, id }) {
      const db = dbOf(projectPath)
      const r = db.prepare('SELECT * FROM voice_profile WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!r) return { removed: false }
      db.prepare('DELETE FROM voice_profile WHERE id = ?').run(id)
      commitAll(projectPath, `[⑩音色] 解绑 ${String(r['character_id'])}`)
      return { removed: true }
    }
  }
}
