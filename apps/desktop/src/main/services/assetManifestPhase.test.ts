import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { Phase } from '@dc/contracts'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { createAssetService } from './assetService'

function setup(): { db: DatabaseSync; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dc-phase-manifest-'))
  const dir = join(root, 'proj')
  const db = openDatabase(join(dir, DB_DIR, DB_FILE))
  db.prepare('INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    'p-1',
    '剧',
    dir,
    '16:9',
    24,
    new Date().toISOString()
  )
  db.prepare(
    `INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
     VALUES ('seg-1', 'p-1', 1, 15, 362, 15.08, 0.5, 0.5, 14.08, '客厅', '[]', 'pending', 0)`
  ).run()
  db.prepare(
    `INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker) VALUES
     ('shot-1', 'seg-1', 1, 10, '中景', '固定', '赵建飞站在客厅里', '我回来了。', '赵建飞')`
  ).run()
  db.prepare(
    'INSERT INTO character (id, project_id, name, aliases, importance) VALUES (?, ?, ?, ?, ?)'
  ).run('c-1', 'p-1', '赵建飞', '[]', 'lead')
  return { db, dir }
}

const CHAR_PHASES: Phase[] = [
  { id: 'A', name: '常态', order: 0, prompt: '深灰夹克，短寸头' },
  { id: 'B', name: '受伤', order: 1, parentId: 'A', prompt: '左脸擦伤，夹克破口', trigger: '受伤' },
  { id: 'D', name: '重伤', order: 2, parentId: 'B', prompt: '绷带缠头，血迹干涸', trigger: '重伤' }
]

const SCENE_PHASES: Phase[] = [
  { id: 'S0', name: '常态', order: 0, prompt: '木家具，暖光' },
  { id: 'S1', name: '被砸毁', order: 1, parentId: 'S0', prompt: '家具翻倒，玻璃碎裂', trigger: '砸' }
]

function seedAsset(
  db: DatabaseSync,
  dir: string,
  kind: 'character' | 'scene',
  name: string,
  phases: Phase[],
  images: { file: string; phaseId?: string }[]
): void {
  const stored = images.map((image) => {
    const rel = `资产/${kind}/${image.file}`
    mkdirSync(join(dir, '资产', kind), { recursive: true })
    writeFileSync(join(dir, rel), Buffer.from(image.file))
    return { path: rel, sha256: '0'.repeat(64), bytes: image.file.length, ...(image.phaseId ? { phaseId: image.phaseId } : {}) }
  })
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    `asset-${kind}-${name}`,
    'p-1',
    kind,
    name,
    '[]',
    JSON.stringify(stored),
    JSON.stringify({ kind, phases }),
    stored.length ? 'ready' : 'missing'
  )
}

function seedCharacters(db: DatabaseSync, dir: string): void {
  seedAsset(db, dir, 'character', '赵建飞', CHAR_PHASES, [
    { file: 'A.png', phaseId: 'A' },
    { file: 'B.png', phaseId: 'B' },
    { file: 'D.png', phaseId: 'D' }
  ])
}

function seedScene(db: DatabaseSync, dir: string): void {
  seedAsset(db, dir, 'scene', '客厅', SCENE_PHASES, [
    { file: 'S0.png', phaseId: 'S0' },
    { file: 'S1.png', phaseId: 'S1' }
  ])
}

function setShot(db: DatabaseSync, line: string | null, visual: string): void {
  db.prepare('UPDATE shot SET line = ?, visual = ? WHERE id = ?').run(line, visual, 'shot-1')
}

describe('assetService.manifest phase tree', () => {
  it('picks the phase image whose trigger is hit by a shot line, and labels the source', () => {
    const { db, dir } = setup()
    seedCharacters(db, dir)
    seedScene(db, dir)
    setShot(db, '你受伤了？', '赵建飞捂着左脸')
    const assets = createAssetService({ getDb: () => db })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    const ref = manifest.refs.find((item) => item.name === '赵建飞')!
    expect(ref.source).toBe('角色:赵建飞·受伤')
    expect(ref.path).toBe('资产/character/B.png')
    db.close()
  })

  it('prefers the deepest matching phase when several triggers appear', () => {
    const { db, dir } = setup()
    seedCharacters(db, dir)
    seedScene(db, dir)
    setShot(db, '他重伤倒地，伤口又裂开', '赵建飞倒在血泊里')
    const assets = createAssetService({ getDb: () => db })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    const ref = manifest.refs.find((item) => item.name === '赵建飞')!
    expect(ref.source).toBe('角色:赵建飞·重伤')
    expect(ref.path).toBe('资产/character/D.png')
    db.close()
  })

  it('falls back to the root phase image when no trigger matches', () => {
    const { db, dir } = setup()
    seedCharacters(db, dir)
    seedScene(db, dir)
    setShot(db, '我回来了。', '赵建飞走进客厅')
    const assets = createAssetService({ getDb: () => db })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    const ref = manifest.refs.find((item) => item.name === '赵建飞')!
    expect(ref.source).toBe('角色:赵建飞')
    expect(ref.path).toBe('资产/character/A.png')
    db.close()
  })

  it('lets a manual phaseHint win over the trigger match', () => {
    const { db, dir } = setup()
    seedCharacters(db, dir)
    seedScene(db, dir)
    setShot(db, '你受伤了？', '赵建飞捂着左脸')
    const assets = createAssetService({ getDb: () => db })
    const manifest = assets.manifest({
      projectPath: dir,
      segmentNo: 1,
      phaseHints: [{ assetName: '赵建飞', phaseId: 'D' }]
    })
    const ref = manifest.refs.find((item) => item.name === '赵建飞')!
    expect(ref.source).toBe('角色:赵建飞·重伤')
    expect(ref.path).toBe('资产/character/D.png')
    db.close()
  })

  it('warns and falls back when a manual hint points at an unknown phase', () => {
    const { db, dir } = setup()
    seedCharacters(db, dir)
    seedScene(db, dir)
    setShot(db, '你受伤了？', '赵建飞捂着左脸')
    const assets = createAssetService({ getDb: () => db })
    const manifest = assets.manifest({
      projectPath: dir,
      segmentNo: 1,
      phaseHints: [{ assetName: '赵建飞', phaseId: 'missing' }]
    })
    const ref = manifest.refs.find((item) => item.name === '赵建飞')!
    expect(ref.source).toBe('角色:赵建飞·受伤')
    expect(manifest.warnings.some((warning) => warning.includes('手动指定的阶段不存在'))).toBe(true)
    db.close()
  })

  it('applies the same trigger/root logic to scene phase trees', () => {
    const { db, dir } = setup()
    seedCharacters(db, dir)
    seedScene(db, dir)
    setShot(db, null, '客厅被砸得一片狼藉')
    const assets = createAssetService({ getDb: () => db })
    const smashed = assets.manifest({ projectPath: dir, segmentNo: 1 })
    const sceneRef = smashed.refs.find((item) => item.name === '客厅')!
    expect(sceneRef.source).toBe('场景:客厅·被砸毁')
    expect(sceneRef.path).toBe('资产/scene/S1.png')

    setShot(db, null, '客厅里很安静，暖光落在木家具上')
    const normal = assets.manifest({ projectPath: dir, segmentNo: 1 })
    const normalRef = normal.refs.find((item) => item.name === '客厅')!
    expect(normalRef.source).toBe('场景:客厅')
    expect(normalRef.path).toBe('资产/scene/S0.png')
    db.close()
  })

  it('keeps legacy behavior for assets without phases (latest image, plain source)', () => {
    const { db, dir } = setup()
    seedAsset(db, dir, 'character', '赵建飞', [], [
      { file: 'sheet-1.png' },
      { file: 'sheet-2.png' }
    ])
    seedScene(db, dir)
    const assets = createAssetService({ getDb: () => db })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    const ref = manifest.refs.find((item) => item.name === '赵建飞')!
    expect(ref.source).toBe('角色:赵建飞')
    expect(ref.path).toBe('资产/character/sheet-2.png')
    db.close()
  })
})
