import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from './schema'
import { openDatabase } from './database'

function buildV9Database(): { dbPath: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'dc-episode-mig-'))
  const dbPath = join(dir, 'app.db')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON')
  for (const migration of MIGRATIONS.filter((m) => m.version <= 9)) {
    db.exec(migration.sql)
    db.exec(`PRAGMA user_version = ${migration.version}`)
  }
  return { dbPath, db }
}

function seedV9(db: DatabaseSync): void {
  db.prepare(
    "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', 'D:/p', '16:9', 24, '2026-01-01T00:00:00.000Z')"
  ).run()
  db.prepare(
    "INSERT INTO script_doc (id, project_id, src_path, kind, structured) VALUES ('doc1', 'p1', 'a.txt', 'prose', '{\"raw\":\"x\"}')"
  ).run()
  db.prepare("INSERT INTO segment (id, project_id, no, status, current_version) VALUES ('s1', 'p1', 1, 'pending', 0)").run()
  db.prepare(
    "INSERT INTO generation (id, segment_id, version, provider, state) VALUES ('g1', 's1', 1, 'runninghub', 'done')"
  ).run()
  db.prepare(
    "INSERT INTO approval (id, segment_id, version, verdict, at) VALUES ('a1', 's1', 1, 'pass', '2026-01-01T00:00:00.000Z')"
  ).run()
}

describe('migration v10 (episode)', () => {
  it('backfills one 「第 1 集」 per project and points existing rows at it', () => {
    const { dbPath, db: old } = buildV9Database()
    seedV9(old)
    old.close()

    const db = openDatabase(dbPath)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    // v10 建立 episode 表；开库会继续升到最新版本（v11 重建 segment 唯一键）
    expect(version.user_version).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)

    const episodes = db.prepare('SELECT id, project_id, no, title, status FROM episode').all() as {
      id: string
      project_id: string
      no: number
      title: string
      status: string
    }[]
    expect(episodes).toHaveLength(1)
    expect(episodes[0]?.project_id).toBe('p1')
    expect(episodes[0]?.no).toBe(1)
    expect(episodes[0]?.title).toBe('第 1 集')
    expect(episodes[0]?.status).toBe('pending')

    const episodeId = episodes[0]!.id
    expect((db.prepare("SELECT episode_id FROM script_doc WHERE id = 'doc1'").get() as { episode_id: string }).episode_id).toBe(episodeId)
    expect((db.prepare("SELECT episode_id FROM segment WHERE id = 's1'").get() as { episode_id: string }).episode_id).toBe(episodeId)
    expect((db.prepare("SELECT episode_id FROM generation WHERE id = 'g1'").get() as { episode_id: string }).episode_id).toBe(episodeId)
    expect((db.prepare("SELECT episode_id FROM approval WHERE id = 'a1'").get() as { episode_id: string }).episode_id).toBe(episodeId)

    // UNIQUE(project_id, no) 兜住重复集号
    expect(() =>
      db
        .prepare(
          "INSERT INTO episode (id, project_id, no, title, status, created_at, updated_at) VALUES ('dup', 'p1', 1, 'x', 'pending', 'x', 'x')"
        )
        .run()
    ).toThrow()

    // 外键与索引按现有风格补齐
    const segmentFks = db.prepare('PRAGMA foreign_key_list(segment)').all() as { table: string; from: string }[]
    expect(segmentFks.some((fk) => fk.table === 'episode' && fk.from === 'episode_id')).toBe(true)
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map(
      (r) => r.name
    )
    for (const name of [
      'idx_episode_project',
      'idx_script_doc_episode',
      'idx_segment_episode',
      'idx_generation_episode',
      'idx_approval_episode'
    ]) {
      expect(indexes).toContain(name)
    }
    db.close()
  })

  it('keeps multiple projects separate and does not duplicate episodes on reopen', () => {
    const { dbPath, db: old } = buildV9Database()
    seedV9(old)
    // 同一个库里理论上只有一个项目；这里验证迁移 SQL 的按项目分布（避免引用错项目）
    old.prepare(
      "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p2', '剧2', 'D:/p2', '16:9', 24, '2026-01-01T00:00:00.000Z')"
    ).run()
    old.close()

    const db = openDatabase(dbPath)
    const rows = db.prepare('SELECT project_id, no FROM episode ORDER BY project_id').all() as {
      project_id: string
      no: number
    }[]
    expect(rows).toEqual([
      { project_id: 'p1', no: 1 },
      { project_id: 'p2', no: 1 }
    ])
    db.close()

    const reopened = openDatabase(dbPath)
    const count = reopened.prepare('SELECT COUNT(*) AS c FROM episode').get() as { c: number }
    expect(count.c).toBe(2)
    reopened.close()
  })
})
