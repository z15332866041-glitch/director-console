import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from './schema'
import { openDatabase } from './database'

/** 只把库建到 v12（usage_log 还没有 episode_id），模拟升级前的真实项目库。 */
function buildV12Database(): { dbPath: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'dc-usage-mig-'))
  const dbPath = join(dir, 'app.db')
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON')
  for (const migration of MIGRATIONS.filter((m) => m.version <= 12)) {
    if (migration.rebuild) db.exec('PRAGMA foreign_keys = OFF')
    db.exec(migration.sql)
    db.exec(`PRAGMA user_version = ${migration.version}`)
    if (migration.rebuild) db.exec('PRAGMA foreign_keys = ON')
  }
  return { dbPath, db }
}

function seedV12(db: DatabaseSync): void {
  db.prepare(
    "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', 'D:/p', '16:9', 24, '2026-01-01T00:00:00.000Z')"
  ).run()
  db.prepare(
    "INSERT INTO episode (id, project_id, no, title, status, created_at, updated_at) VALUES ('e1', 'p1', 1, '第 1 集', 'pending', 'x', 'x')"
  ).run()
  // v12 的 usage_log 没有 episode_id 列：老账目无法拆到集
  const insert = db.prepare(
    'INSERT INTO usage_log (id, at, kind, provider, model, prompt_tokens, completion_tokens, cost_amount, cost_unit, ref_id, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
  insert.run('u1', '2026-01-01T00:00:01.000Z', 'llm', 'opencode', 'deepseek', 100, 20, 0, null, null, null)
  insert.run('u2', '2026-01-01T00:00:02.000Z', 'image', 'agnes', null, 0, 0, 0.02, 'usd', 'a1', '{"references":1}')
}

describe('migration v13 (usage_log.episode_id)', () => {
  it('adds episode_id, keeps old rows as NULL (全项目口径), creates index', () => {
    const { dbPath, db: old } = buildV12Database()
    seedV12(old)
    // v12 里确实没有这一列
    const before = (old.prepare('PRAGMA table_info(usage_log)').all() as { name: string }[]).map((r) => r.name)
    expect(before).not.toContain('episode_id')
    old.close()

    const db = openDatabase(dbPath)
    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBeGreaterThanOrEqual(13)
    expect(version.user_version).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version)

    const columns = (db.prepare('PRAGMA table_info(usage_log)').all() as { name: string; notnull: number }[]).map(
      (r) => r.name
    )
    expect(columns).toContain('episode_id')
    // 可空：迁移后的历史账目 episode_id 为 NULL = 全项目口径
    const rows = db.prepare('SELECT id, episode_id FROM usage_log ORDER BY id').all() as {
      id: string
      episode_id: string | null
    }[]
    expect(rows).toEqual([
      { id: 'u1', episode_id: null },
      { id: 'u2', episode_id: null }
    ])

    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map(
      (r) => r.name
    )
    expect(indexes).toContain('idx_usage_episode')

    // 迁移后可以按集记账
    db.prepare(
      "INSERT INTO usage_log (id, at, kind, episode_id, prompt_tokens, completion_tokens, cost_amount) VALUES ('u3', '2026-01-01T00:00:03.000Z', 'video', 'e1', 0, 0, 0)"
    ).run()
    expect((db.prepare("SELECT episode_id FROM usage_log WHERE id = 'u3'").get() as { episode_id: string }).episode_id).toBe(
      'e1'
    )
    db.close()
  })

  it('reopening a migrated db is a no-op (no duplicate column)', () => {
    const { dbPath, db: old } = buildV12Database()
    seedV12(old)
    old.close()

    const once = openDatabase(dbPath)
    once.close()
    const twice = openDatabase(dbPath)
    expect((twice.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(
      MIGRATIONS[MIGRATIONS.length - 1]!.version
    )
    const count = twice.prepare("SELECT COUNT(*) AS c FROM pragma_table_info('usage_log') WHERE name = 'episode_id'").get() as {
      c: number
    }
    expect(count.c).toBe(1)
    // 历史账目仍是 NULL，没有被迁移误改
    expect((twice.prepare('SELECT COUNT(*) AS c FROM usage_log WHERE episode_id IS NULL').get() as { c: number }).c).toBe(2)
    twice.close()
  })
})
