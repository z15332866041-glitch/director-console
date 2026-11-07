import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from './schema'
import { openDatabase } from './database'

describe('openDatabase', () => {
  it('creates schema and sets version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-db-'))
    const dbPath = join(dir, '.director', 'app.db')
    const db = openDatabase(dbPath)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name)
    expect(tables).toContain('project')
    expect(tables).toContain('segment')
    expect(tables).toContain('voice_profile')
    expect(tables).toContain('character')
    expect(tables).toContain('rerun_feedback')
    const projectColumns = (db.prepare('PRAGMA table_info(project)').all() as { name: string }[]).map((r) => r.name)
    expect(projectColumns).toContain('prompt_level')
    const segmentColumns = (db.prepare('PRAGMA table_info(segment)').all() as { name: string }[]).map((r) => r.name)
    expect(segmentColumns).toContain('prompt_level')
    expect(segmentColumns).toContain('genre')
    const characterColumns = (db.prepare('PRAGMA table_info(character)').all() as { name: string }[]).map((r) => r.name)
    expect(characterColumns).toContain('appearance')
    expect(characterColumns).toContain('voice_prompt')
    expect(characterColumns).toContain('voice_preview')
    const voiceColumns = (db.prepare('PRAGMA table_info(voice_profile)').all() as { name: string }[]).map((r) => r.name)
    expect(voiceColumns).toEqual(expect.arrayContaining(['provider', 'voice_id', 'design_prompt', 'preview_text', 'activated_at']))
    expect(tables).toContain('voice_design_candidate')
    const v = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(v.user_version).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)
    db.close()
  })

  it('is idempotent on reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-db-'))
    const dbPath = join(dir, '.director', 'app.db')
    openDatabase(dbPath).close()
    const db = openDatabase(dbPath)
    const v = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(v.user_version).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)
    db.close()
  })

  it('upgrades an existing v4 character library to the latest schema (appearance + narrator)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-db-'))
    const dbPath = join(dir, 'app.db')
    const old = new DatabaseSync(dbPath)
    for (const m of MIGRATIONS.filter((migration) => migration.version <= 4)) {
      old.exec(m.sql)
      old.exec(`PRAGMA user_version = ${m.version}`)
    }
    old.close()

    const db = openDatabase(dbPath)
    const v = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(v.user_version).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)
    expect(v.user_version).toBeGreaterThanOrEqual(6)
    const columns = (db.prepare('PRAGMA table_info(character)').all() as { name: string }[]).map((r) => r.name)
    expect(columns).toContain('appearance')
    expect(columns).toContain('is_narrator')
    expect(columns).toContain('narrator_use_lead')
    const narratorCol = db.prepare('PRAGMA table_info(character)').all() as { name: string; notnull: number }[]
    expect(narratorCol.find((c) => c.name === 'is_narrator')?.notnull).toBe(1)
    db.close()
  })
})
