import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from './schema'
import { openDatabase } from './database'

function buildV14Database(): { dbPath: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'dc-shot-board-mig-'))
  const dbPath = join(dir, 'app.db')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON')
  for (const migration of MIGRATIONS.filter((m) => m.version <= 14)) {
    db.exec(migration.sql)
    db.exec(`PRAGMA user_version = ${migration.version}`)
  }
  db.prepare(
    "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', 'D:/p', '16:9', 24, '2026-01-01T00:00:00.000Z')"
  ).run()
  db.prepare(
    "INSERT INTO segment (id, project_id, no, scene, status, current_version) VALUES ('s1', 'p1', 1, '客厅', 'pending', 0)"
  ).run()
  db.prepare(
    "INSERT INTO shot (id, segment_id, no, dur_sec, visual) VALUES ('shot-1', 's1', 1, 5, '小明起身')"
  ).run()
  return { dbPath, db }
}

describe('migration v15 (shot_board)', () => {
  it('creates shot_board on v14 → v15 and keeps defaults', () => {
    const { dbPath, db: old } = buildV14Database()
    const before = (old.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='shot_board'").all()) as unknown[]
    expect(before).toHaveLength(0)
    old.close()

    const db = openDatabase(dbPath)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)
    expect(version.user_version).toBeGreaterThanOrEqual(15)

    const columns = (db.prepare('PRAGMA table_info(shot_board)').all() as { name: string }[]).map((row) => row.name)
    expect(columns).toEqual(
      expect.arrayContaining([
        'id',
        'project_id',
        'shot_id',
        'segment_id',
        'enabled',
        'prompt',
        'ref_asset_ids',
        'candidates',
        'picked_path',
        'created_at',
        'updated_at'
      ])
    )

    db.prepare(
      `INSERT INTO shot_board (id, project_id, shot_id, segment_id, created_at, updated_at)
       VALUES ('b1', 'p1', 'shot-1', 's1', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z')`
    ).run()
    const row = db.prepare('SELECT * FROM shot_board WHERE id = ?').get('b1') as Record<string, unknown>
    expect(Number(row['enabled'])).toBe(0)
    expect(row['prompt']).toBeNull()
    expect(row['ref_asset_ids']).toBe('[]')
    expect(row['candidates']).toBe('[]')
    expect(row['picked_path']).toBeNull()

    // shot_id 全局唯一：同一镜头只能有一条分镜图记录
    expect(() =>
      db
        .prepare(
          `INSERT INTO shot_board (id, project_id, shot_id, segment_id, created_at, updated_at)
           VALUES ('b2', 'p1', 'shot-1', 's1', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z')`
        )
        .run()
    ).toThrowError(/UNIQUE/i)
    db.close()

    // 重开幂等
    const reopened = openDatabase(dbPath)
    expect((reopened.prepare('SELECT COUNT(*) AS c FROM shot_board').get() as { c: number }).c).toBe(1)
    reopened.close()
  })
})
