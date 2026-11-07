import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from './schema'
import { openDatabase } from './database'

const LATEST = MIGRATIONS[MIGRATIONS.length - 1]!.version

/** 建一个真正的 v10 库（含 episode 表与 episode_id 列）。 */
function buildV10(dbPath: string): DatabaseSync {
  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON')
  for (const migration of MIGRATIONS.filter((m) => m.version <= 10)) {
    db.exec(migration.sql)
    db.exec(`PRAGMA user_version = ${migration.version}`)
  }
  return db
}

function buildV10Database(): { dbPath: string; db: DatabaseSync } {
  const dir = mkdtempSync(join(tmpdir(), 'dc-seg-mig-'))
  const dbPath = join(dir, 'app.db')
  return { dbPath, db: buildV10(dbPath) }
}

function seedV10(db: DatabaseSync): void {
  db.prepare(
    "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', 'D:/p', '16:9', 24, '2026-01-01T00:00:00.000Z')"
  ).run()
  db.prepare(
    "INSERT INTO episode (id, project_id, no, title, status, created_at, updated_at) VALUES ('e1', 'p1', 1, '第 1 集', 'scripted', 'x', 'x')"
  ).run()
  db.prepare(
    "INSERT INTO episode (id, project_id, no, title, status, created_at, updated_at) VALUES ('e2', 'p1', 2, '第 2 集', 'pending', 'x', 'x')"
  ).run()

  const segment = db.prepare(
    `INSERT INTO segment
     (id, project_id, episode_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version, prompt_level, genre)
     VALUES (?, 'p1', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  // 正常集内段：第 1 集 1、2 段
  segment.run('s1', 'e1', 1, 5, 120, 4.5, 0.5, 0.5, 4.2, '客厅', '[]', 'pending', 3, 'detailed', 'action')
  segment.run('s2', 'e1', 2, 4, 96, 3.6, 0.4, 0.6, 3.3, '街道', '[]', 'approved', 0, null, 'drama')
  // 老数据：episode_id 为空，v11 应回填到默认集（no 最小的 e1）
  segment.run('s3', null, 3, 6, 144, 5.4, 0.5, 0.5, 5.0, '巷口', null, 'locked', 1, null, 'drama')
  // 另一个集也已有段（旧唯一键只按 project_id + no，所以这里用 4 段避开冲突）
  segment.run('s4', 'e2', 4, 7, 168, 6.3, 0.5, 0.5, 6.0, '天台', '[]', 'pending', 0, null, 'drama')

  db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual) VALUES ('sh1', 's1', 1, 5, '镜头1')").run()
  db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual) VALUES ('sh3', 's3', 1, 6, '镜头3')").run()
  db.prepare(
    "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES ('pr1', 's1', 2, '提示词', 'director-console', 'minimax-h3', 'manual')"
  ).run()
  db.prepare(
    "INSERT INTO generation (id, segment_id, episode_id, version, provider, state, file) VALUES ('g1', 's1', 'e1', 1, 'runninghub', 'done', '生成/段01/a.mp4')"
  ).run()
  // 手工插入的旧行：episode_id 为空，v11 按 segment 回填
  db.prepare(
    "INSERT INTO generation (id, segment_id, episode_id, version, provider, state) VALUES ('g3', 's3', NULL, 1, 'runninghub', 'failed')"
  ).run()
  db.prepare(
    "INSERT INTO approval (id, segment_id, episode_id, version, verdict, note, at) VALUES ('a1', 's1', 'e1', 1, 'pass', '过', '2026-01-01T00:00:00.000Z')"
  ).run()
  db.prepare(
    "INSERT INTO approval (id, segment_id, episode_id, version, verdict, note, at) VALUES ('a3', 's3', NULL, 1, 'reject', '重拍', '2026-01-02T00:00:00.000Z')"
  ).run()
  db.prepare(
    "INSERT INTO qc_finding (id, segment_id, version, kind, severity, detail) VALUES ('q1', 's1', 1, 'face', 'warn', '脸偏')"
  ).run()
}

function openV10(): DatabaseSync {
  const { dbPath, db: old } = buildV10Database()
  seedV10(old)
  old.close()
  return openDatabase(dbPath)
}

describe('migration v11 (segment unique per episode)', () => {
  it('rebuilds segment without losing data and keeps child foreign keys on segment(id)', () => {
    const db = openV10()

    const version = db.prepare('PRAGMA user_version').get() as { user_version: number }
    expect(version.user_version).toBe(LATEST)
    expect(LATEST).toBeGreaterThanOrEqual(11)

    const segments = db
      .prepare('SELECT id, project_id, episode_id, no, requested_sec, frames, actual_sec, scene, "cast", status, current_version, prompt_level, genre FROM segment ORDER BY id')
      .all() as Record<string, unknown>[]

    expect(segments).toHaveLength(4)
    expect(segments.map((s) => s['id'])).toEqual(['s1', 's2', 's3', 's4'])

    // 行数据一字不差（含档位/类型/状态/版本/时长）
    const s1 = segments.find((s) => s['id'] === 's1')!
    expect(s1).toMatchObject({
      project_id: 'p1',
      episode_id: 'e1',
      no: 1,
      requested_sec: 5,
      frames: 120,
      actual_sec: 4.5,
      scene: '客厅',
      cast: '[]',
      status: 'pending',
      current_version: 3,
      prompt_level: 'detailed',
      genre: 'action'
    })
    expect(segments.find((s) => s['id'] === 's2')?.status).toBe('approved')
    expect(segments.find((s) => s['id'] === 's3')?.status).toBe('locked')
    // 旧数据 episode_id 为空 → 回填默认集（no 最小的 e1）
    expect(segments.find((s) => s['id'] === 's3')?.episode_id).toBe('e1')
    expect(segments.find((s) => s['id'] === 's3')?.cast).toBeNull()
    expect(segments.find((s) => s['id'] === 's4')?.episode_id).toBe('e2')
    expect(segments.every((s) => s['episode_id'] !== null)).toBe(true)

    // 子表数据与关联完整
    expect((db.prepare('SELECT COUNT(*) AS c FROM shot').get() as { c: number }).c).toBe(2)
    expect((db.prepare('SELECT COUNT(*) AS c FROM prompt_rev').get() as { c: number }).c).toBe(1)
    expect((db.prepare('SELECT COUNT(*) AS c FROM generation').get() as { c: number }).c).toBe(2)
    expect((db.prepare('SELECT COUNT(*) AS c FROM approval').get() as { c: number }).c).toBe(2)
    expect((db.prepare('SELECT COUNT(*) AS c FROM qc_finding').get() as { c: number }).c).toBe(1)
    const join = db
      .prepare("SELECT s.id, g.project_id, g.no FROM shot s JOIN segment g ON g.id = s.segment_id ORDER BY s.id")
      .all() as { id: string; project_id: string; no: number }[]
    expect(join).toEqual([
      { id: 'sh1', project_id: 'p1', no: 1 },
      { id: 'sh3', project_id: 'p1', no: 3 }
    ])

    // 外键仍指向 segment(id)：子表定义未变，check 无悬挂
    const shotFks = db.prepare('PRAGMA foreign_key_list(shot)').all() as { table: string; from: string; to: string }[]
    expect(shotFks).toEqual([expect.objectContaining({ table: 'segment', from: 'segment_id', to: 'id' })])
    const segFks = db.prepare('PRAGMA foreign_key_list(segment)').all() as { table: string; from: string }[]
    expect(segFks.some((fk) => fk.table === 'episode' && fk.from === 'episode_id')).toBe(true)
    expect(segFks.some((fk) => fk.table === 'project' && fk.from === 'project_id')).toBe(true)
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])

    const indexes = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'segment'").all() as {
        name: string
      }[]
    ).map((r) => r.name)
    expect(indexes).toContain('idx_segment_project')
    expect(indexes).toContain('idx_segment_episode')
    expect(indexes).toContain('ux_segment_legacy_no')

    db.close()
  })

  it('allows the same segment no in different episodes but rejects duplicates inside one episode', () => {
    const db = openV10()

    // 跨集同号段：第 2 集从第 1 段重新编号
    db.prepare("INSERT INTO segment (id, project_id, episode_id, no, status, current_version) VALUES ('s-e2-1', 'p1', 'e2', 1, 'pending', 0)").run()
    expect(
      (db.prepare("SELECT id FROM segment WHERE episode_id = 'e2' ORDER BY no").all() as { id: string }[]).map((r) => r.id)
    ).toEqual(['s-e2-1', 's4'])

    // 同集重复段号仍被唯一键挡住
    expect(() =>
      db
        .prepare("INSERT INTO segment (id, project_id, episode_id, no, status, current_version) VALUES ('dup', 'p1', 'e1', 1, 'pending', 0)")
        .run()
    ).toThrow(/UNIQUE/)
    expect(() =>
      db
        .prepare("INSERT INTO segment (id, project_id, episode_id, no, status, current_version) VALUES ('dup2', 'p1', 'e2', 1, 'pending', 0)")
        .run()
    ).toThrow(/UNIQUE/)

    // 兼容旧行：没有 episode_id 的段仍按「项目内段号」唯一，不会重复占号
    db.prepare("INSERT INTO segment (id, project_id, no, status, current_version) VALUES ('legacy9', 'p1', 9, 'pending', 0)").run()
    expect(() =>
      db
        .prepare("INSERT INTO segment (id, project_id, no, status, current_version) VALUES ('legacy9dup', 'p1', 9, 'pending', 0)")
        .run()
    ).toThrow(/UNIQUE/)

    db.close()
  })

  it('is idempotent on reopen and backfills generation/approval episode_id', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-seg-mig-'))
    const dbPath = join(dir, 'app.db')
    const seeded = buildV10DatabaseAndSeed(dbPath)
    seeded.close()

    const db = openDatabase(dbPath)
    const episodeOf = (table: string, id: string): string =>
      (db.prepare(`SELECT episode_id FROM ${table} WHERE id = ?`).get(id) as { episode_id: string }).episode_id
    expect(episodeOf('generation', 'g3')).toBe('e1')
    expect(episodeOf('approval', 'a3')).toBe('e1')
    db.close()

    // 重开不再迁移、不重复拷数据
    const again = openDatabase(dbPath)
    expect((again.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(LATEST)
    expect((again.prepare('SELECT COUNT(*) AS c FROM segment').get() as { c: number }).c).toBe(4)
    expect((again.prepare('SELECT COUNT(*) AS c FROM shot').get() as { c: number }).c).toBe(2)
    again.close()
  })
})

/** 在指定路径建 v10 库并塞数据（供重开幂等测试用）。 */
function buildV10DatabaseAndSeed(dbPath: string): DatabaseSync {
  const db = buildV10(dbPath)
  seedV10(db)
  return db
}
