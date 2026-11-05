import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { createAssetService } from './assetService'

function setup(extractionScenes: { name: string; timeOfDay?: string[] }[]) {
  const root = mkdtempSync(join(tmpdir(), 'dc-night-'))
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
     VALUES (?, ?, 1, 15, 362, 15.08, 0.5, 0.5, 14.08, NULL, '[]', 'pending', 0)`
  ).run('seg-1', 'p-1')
  const structured = {
    raw: '第1场 客厅',
    scenes: [{ index: 1, title: '客厅', text: '第1场 客厅' }],
    stats: { chars: 5, scenes: 1 },
    extraction: { docType: 'prose', characters: [], scenes: extractionScenes, dialogue: [], suggestions: [] }
  }
  db.prepare('INSERT INTO script_doc (id, project_id, src_path, kind, structured) VALUES (?, ?, ?, ?, ?)').run(
    'doc-1',
    'p-1',
    '剧本/导入/a.txt',
    'prose',
    JSON.stringify(structured)
  )
  const assets = createAssetService({ getDb: () => db })
  return { root, dir, db, assets }
}

function seedAsset(
  db: DatabaseSync,
  projectPath: string,
  kind: 'scene' | 'prop',
  name: string,
  files: string[] = [name],
  features: Record<string, unknown> = {}
): string {
  const images = files.map((file, index) => {
    const rel = `资产/${kind}/${name}-${index}.png`
    mkdirSync(join(projectPath, '资产', kind), { recursive: true })
    writeFileSync(join(projectPath, rel), Buffer.from(file))
    return { path: rel, sha256: '0'.repeat(64), bytes: Buffer.byteLength(file) }
  })
  const id = `asset-${kind}-${name}`
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, 'p-1', kind, name, '[]', JSON.stringify(images), JSON.stringify(features), 'ready')
  return id
}

function setScene(db: DatabaseSync, scene: string): void {
  db.prepare('UPDATE segment SET scene = ? WHERE no = 1').run(scene)
}

describe('assetService.manifest night priority', () => {
  it('uses 场景名·夜 for a night-only scene', () => {
    const { db, dir, assets } = setup([{ name: '客厅', timeOfDay: ['night'] }])
    seedAsset(db, dir, 'scene', '客厅')
    seedAsset(db, dir, 'scene', '客厅·夜', ['night'])
    setScene(db, '客厅')
    const m = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(m.refs.map((ref) => ref.name)).toEqual(['客厅·夜'])
    db.close()
  })

  it('prefers the night variant when the segment prompt is explicitly at night', () => {
    const { db, dir, assets } = setup([{ name: '客厅', timeOfDay: ['day', 'night'] }])
    seedAsset(db, dir, 'scene', '客厅')
    seedAsset(db, dir, 'scene', '客厅·夜', ['night'])
    setScene(db, '客厅')
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES ('pr-1', 'seg-1', 1, ?, 'dc', 'minimax-h3', 'agent')"
    ).run('夜晚的客厅，窗外有霓虹灯。')
    const m = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(m.refs.map((ref) => ref.name)).toEqual(['客厅·夜'])
    db.close()
  })

  it('keeps the base image for a day segment even when a night variant exists', () => {
    const { db, dir, assets } = setup([{ name: '客厅', timeOfDay: ['day', 'night'] }])
    seedAsset(db, dir, 'scene', '客厅')
    seedAsset(db, dir, 'scene', '客厅·夜', ['night'])
    setScene(db, '客厅')
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES ('pr-1', 'seg-1', 1, ?, 'dc', 'minimax-h3', 'agent')"
    ).run('白天的客厅，阳光照进来。')
    const m = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(m.refs.map((ref) => ref.name)).toEqual(['客厅'])
    db.close()
  })

  it('falls back to the base image when the night variant has no image yet', () => {
    const { db, dir, assets } = setup([{ name: '客厅', timeOfDay: ['night'] }])
    seedAsset(db, dir, 'scene', '客厅')
    seedAsset(db, dir, 'scene', '客厅·夜', [])
    setScene(db, '客厅')
    const m = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(m.refs.map((ref) => ref.name)).toEqual(['客厅'])
    db.close()
  })

  it('never uses a night variant for a day segment when the base image is missing', () => {
    const { db, dir, assets } = setup([{ name: '客厅', timeOfDay: ['day'] }])
    seedAsset(db, dir, 'scene', '客厅·夜', ['night'])
    setScene(db, '客厅')
    const m = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(m.refs).toEqual([])
    expect(m.warnings.join()).toContain('本段还没有可用参考图')
    db.close()
  })

  it('honors a segment scene that already carries the ·夜 suffix', () => {
    const { db, dir, assets } = setup([{ name: '客厅', timeOfDay: ['day'] }])
    seedAsset(db, dir, 'scene', '客厅')
    seedAsset(db, dir, 'scene', '客厅·夜', ['night'])
    setScene(db, '客厅·夜')
    const m = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(m.refs.map((ref) => ref.name)).toEqual(['客厅·夜'])
    db.close()
  })

  it('keeps prop matching by prompt text unchanged', () => {
    const { db, dir, assets } = setup([{ name: '客厅', timeOfDay: ['day'] }])
    seedAsset(db, dir, 'scene', '客厅')
    seedAsset(db, dir, 'prop', '搪瓷缸')
    setScene(db, '客厅')
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES ('pr-1', 'seg-1', 1, ?, 'dc', 'minimax-h3', 'agent')"
    ).run('他端起搪瓷缸喝水。')
    const m = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(m.refs.map((ref) => ref.source)).toEqual(['场景:客厅', '道具:搪瓷缸'])
    db.close()
  })
})
