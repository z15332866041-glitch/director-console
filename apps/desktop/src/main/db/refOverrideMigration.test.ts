import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { parseRefOverride } from '@dc/contracts'
import { MIGRATIONS } from './schema'
import { openDatabase } from './database'

function buildV11Database(): { dbPath: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'dc-ref-override-mig-'))
  const dbPath = join(dir, 'app.db')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON')
  for (const migration of MIGRATIONS.filter((m) => m.version <= 11)) {
    db.exec(migration.sql)
    db.exec(`PRAGMA user_version = ${migration.version}`)
  }
  db.prepare(
    "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', 'D:/p', '16:9', 24, '2026-01-01T00:00:00.000Z')"
  ).run()
  db.prepare(
    "INSERT INTO segment (id, project_id, no, scene, status, current_version) VALUES ('s1', 'p1', 1, '客厅', 'pending', 0)"
  ).run()
  return { dbPath, db }
}

function columns(db: DatabaseSync): string[] {
  return (db.prepare('PRAGMA table_info(segment)').all() as { name: string }[]).map((row) => row.name)
}

describe('migration v12 (segment.ref_override)', () => {
  it('adds ref_override and keeps old rows on NULL (= 自动)', () => {
    const { dbPath, db: old } = buildV11Database()
    expect(columns(old)).not.toContain('ref_override')
    old.close()

    const db = openDatabase(dbPath)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)
    // v12 之后还有 v13（用量按集），这里只断言至少到 v12 且 ref_override 已就位
    expect(version.user_version).toBeGreaterThanOrEqual(12)
    expect(columns(db)).toContain('ref_override')
    expect((db.prepare("SELECT ref_override FROM segment WHERE id = 's1'").get() as { ref_override: string | null }).ref_override).toBeNull()

    // 写入覆盖 → 重开库仍是同一份 JSON（迁移幂等）
    const refs = [
      { assetId: 'a1', name: '客厅', path: '资产/scene/客厅.png' },
      { assetId: 'a2', name: '赵建飞', path: '资产/character/赵建飞.png', phaseId: 'P1' }
    ]
    db.prepare("UPDATE segment SET ref_override = ? WHERE id = 's1'").run(JSON.stringify(refs))
    db.close()

    const reopened = openDatabase(dbPath)
    const raw = (reopened.prepare("SELECT ref_override FROM segment WHERE id = 's1'").get() as { ref_override: string })
      .ref_override
    expect(parseRefOverride(raw)).toEqual(refs)
    reopened.close()
  })
})
