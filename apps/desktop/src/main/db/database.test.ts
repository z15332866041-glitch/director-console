import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
})
