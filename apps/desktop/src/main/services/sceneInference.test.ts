import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../db/schema'
import { openDatabase } from '../db/database'
import { inferSegmentScene, sceneNameOfTitle } from './sceneInference'

const STRUCTURED = (lines: { scene: number; text: string }[]) => ({
  raw: lines.map((line) => line.text).join('\n'),
  scenes: [
    { index: 1, title: '第1场 便利店门口 · 夜 · 外', text: '保安：小伙子，别等了。' },
    { index: 2, title: '第2场 街道 · 夜 · 外', text: '赵建飞：五年了，利息也该算清楚。' },
    { index: 3, title: '第3场 出租屋客厅 · 夜 · 内', text: '张敏：我要你把这五年说清楚。' }
  ],
  stats: { chars: 100, scenes: 3 },
  extraction: {
    docType: 'prose',
    characters: [{ name: '赵建飞', aliases: [] }],
    scenes: [{ name: '便利店门口' }, { name: '街道' }, { name: '出租屋客厅' }],
    dialogue: lines.map((line, index) => ({
      id: `d${index + 1}`,
      sceneIndex: line.scene,
      speaker: '赵建飞',
      text: line.text,
      kind: 'dialogue'
    })),
    suggestions: []
  }
})

function freshProject(dir: string): DatabaseSync {
  const db = openDatabase(join(dir, '.director', 'app.db'))
  db.prepare(
    "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', ?, '16:9', 24, '2026-01-01T00:00:00.000Z')"
  ).run(dir)
  db.prepare(
    "INSERT INTO episode (id, project_id, no, title, status, created_at, updated_at) VALUES ('e1', 'p1', 1, '第 1 集', 'pending', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
  ).run()
  return db
}

function addSegment(db: DatabaseSync, id: string, no: number, scene: string | null): void {
  db.prepare(
    `INSERT INTO segment (id, project_id, episode_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
     VALUES (?, 'p1', 'e1', ?, 15, 362, 15.08, 0.5, 0.5, 14.08, ?, '[]', 'pending', 0)`
  ).run(id, no, scene)
}

function addShot(db: DatabaseSync, id: string, segmentId: string, no: number, visual: string, line: string | null, sceneIndex: number | null = null): void {
  db.prepare(
    'INSERT INTO shot (id, segment_id, no, dur_sec, visual, line, speaker, scene_index) VALUES (?, ?, ?, 5, ?, ?, ?, ?)'
  ).run(id, segmentId, no, visual, line, line ? '赵建飞' : null, sceneIndex)
}

function addSceneAsset(db: DatabaseSync, dir: string, name: string): void {
  mkdirSync(join(dir, '资产', 'scene'), { recursive: true })
  const path = `资产/scene/${name}.png`
  writeFileSync(join(dir, path), Buffer.from(name))
  db.prepare(
    "INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, 'p1', 'scene', ?, '[]', ?, '{}', 'ready')"
  ).run(`asset-${name}`, name, JSON.stringify([{ path, sha256: '0'.repeat(64), bytes: 4 }]))
}

function addScript(db: DatabaseSync, structured: unknown): void {
  db.prepare(
    "INSERT INTO script_doc (id, project_id, episode_id, src_path, kind, structured) VALUES ('doc1', 'p1', 'e1', '剧本/a.txt', 'prose', ?)"
  ).run(JSON.stringify(structured))
}


function addLegacyShot(db: DatabaseSync, id: string, segmentId: string, no: number, visual: string, line: string | null): void {
  db.prepare('INSERT INTO shot (id, segment_id, no, dur_sec, visual, line, speaker) VALUES (?, ?, ?, 5, ?, ?, ?)').run(
    id,
    segmentId,
    no,
    visual,
    line,
    line ? '赵建飞' : null
  )
}

describe('段场景推断（v14）', () => {
  it('回退 1：第一个 shot 的 scene_index → 抽取 scenes 名字', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-scene-'))
    const db = freshProject(dir)
    addScript(db, STRUCTURED([{ scene: 2, text: '五年了，利息也该算清楚。' }]))
    addSegment(db, 's1', 1, null)
    addShot(db, 'h1', 's1', 1, '赵建飞沿街走', '五年了，利息也该算清楚。', 2)
    expect(inferSegmentScene(db, 's1')).toEqual({ scene: '街道', source: 'shot_scene_index' })
    db.close()
  })

  it('回退 2：段文本里出现场景资产名（含足够长的名称片段）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-scene-'))
    const db = freshProject(dir)
    addSceneAsset(db, dir, '便利店门口')
    addSegment(db, 's1', 1, null)
    addShot(db, 'h1', 's1', 1, '赵建飞站在便利店卷帘门前', null)
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES ('r1', 's1', 1, '雨夜，赵建飞站在便利店卷帘门前', 'dc', 'minimax-h3', 'template')"
    ).run()
    expect(inferSegmentScene(db, 's1')).toEqual({ scene: '便利店门口', source: 'text_asset' })
    db.close()
  })

  it('回退 3：台词对上剧本某一场', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-scene-'))
    const db = freshProject(dir)
    addScript(db, STRUCTURED([{ scene: 3, text: '我要你把这五年说清楚。' }]))
    addSegment(db, 's1', 1, null)
    addShot(db, 'h1', 's1', 1, '张敏直视赵建飞', '我要你把这五年说清楚。', null)
    expect(inferSegmentScene(db, 's1')).toEqual({ scene: '出租屋客厅', source: 'scene_line' })
    // dialogue 的 0 起 sceneIndex 也能被正文匹配纠正，不依赖 LLM 编号
    expect(sceneNameOfTitle('第3场 出租屋客厅 · 夜 · 内')).toBe('出租屋客厅')
    db.close()
  })

  it('三种回退都没有时返回 null（由门禁 blocking）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-scene-'))
    const db = freshProject(dir)
    addSegment(db, 's1', 1, null)
    addShot(db, 'h1', 's1', 1, '一个模糊的镜头', '没有对应场次的台词', null)
    expect(inferSegmentScene(db, 's1')).toBeNull()
    db.close()
  })
})

describe('migration v14 场景回填', () => {
  function buildV13(): { dbPath: string; db: DatabaseSync; dir: string } {
    const dir = mkdtempSync(join(tmpdir(), 'dc-scene-mig-'))
    const dbPath = join(dir, '.director', 'app.db')
    mkdirSync(join(dir, '.director'), { recursive: true })
    const db = new DatabaseSync(dbPath)
    db.exec('PRAGMA foreign_keys = ON')
    for (const migration of MIGRATIONS.filter((m) => m.version <= 13)) {
      db.exec(migration.sql)
      db.exec(`PRAGMA user_version = ${migration.version}`)
    }
    db.prepare(
      "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', ?, '16:9', 24, '2026-01-01T00:00:00.000Z')"
    ).run(dir)
    db.prepare(
      "INSERT INTO episode (id, project_id, no, title, status, created_at, updated_at) VALUES ('e1', 'p1', 1, '第 1 集', 'pending', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
    ).run()
    return { dbPath, db, dir }
  }

  it('真实库形态：scene 为 NULL + 场景资产存在 → 迁移后每段都有非空 scene', () => {
    const { dbPath, db: old, dir } = buildV13()
    addScript(old, STRUCTURED([
      { scene: 1, text: '小伙子，别等了。' },
      { scene: 2, text: '五年了，利息也该算清楚。' }
    ]))
    addSegment(old, 's1', 1, null)
    addLegacyShot(old, 'h1', 's1', 1, '赵建飞站在便利店卷帘门前', '小伙子，别等了。')
    addSegment(old, 's2', 2, null)
    addLegacyShot(old, 'h2', 's2', 1, '赵建飞沿街走', '五年了，利息也该算清楚。')
    // 场景资产名在段文本里根本没有完整出现，只能靠台词对场次
    addSceneAsset(old, dir, '便利店门口')
    addSceneAsset(old, dir, '街道')
    old.close()

    const db = openDatabase(dbPath)
    const rows = db.prepare('SELECT no, scene FROM segment ORDER BY no').all() as { no: number; scene: string | null }[]
    expect(rows.map((row) => row.scene)).toEqual(['便利店门口', '街道'])
    const columns = (db.prepare('PRAGMA table_info(shot)').all() as { name: string }[]).map((row) => row.name)
    expect(columns).toContain('scene_index')
    db.close()
  })

  it('已有 scene 的行不被覆盖；幂等重开不重复回填', () => {
    const { dbPath, db: old } = buildV13()
    addSegment(old, 's1', 1, '手写场景')
    addLegacyShot(old, 'h1', 's1', 1, '便利店门口', null)
    old.close()
    const once = openDatabase(dbPath)
    expect((once.prepare("SELECT scene FROM segment WHERE id = 's1'").get() as { scene: string }).scene).toBe('手写场景')
    once.close()
    const twice = openDatabase(dbPath)
    expect((twice.prepare("SELECT scene FROM segment WHERE id = 's1'").get() as { scene: string }).scene).toBe('手写场景')
    twice.close()
  })
})
