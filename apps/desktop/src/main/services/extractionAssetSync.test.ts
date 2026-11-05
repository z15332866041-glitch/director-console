import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { ScriptExtraction } from '@dc/contracts'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { parseAssetFeatures, syncExtractionAssets } from './extractionAssetSync'

function setup(): { db: DatabaseSync; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dc-sync-'))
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
  return { db, dir }
}

function extraction(overrides: Partial<ScriptExtraction> = {}): ScriptExtraction {
  return {
    docType: 'prose',
    characters: [],
    scenes: [
      { name: '客厅', prompt: '1990年代中国北方小城客厅，白天，木家具，暖光', timeOfDay: ['day', 'night'] },
      { name: '巷口', prompt: '县城巷口，阴天，水泥墙，自行车' , timeOfDay: ['day'] }
    ],
    props: [
      { name: '搪瓷缸', prompt: '白底蓝边搪瓷缸，掉瓷，1990年代', scene: '客厅' },
      { name: '油纸伞', prompt: '深棕色油纸伞，竹骨，旧' }
    ],
    dialogue: [],
    suggestions: [],
    ...overrides
  }
}

function assets(db: DatabaseSync) {
  return db.prepare('SELECT id, kind, name, images, features, status FROM asset ORDER BY kind, name').all() as {
    id: string
    kind: string
    name: string
    images: string
    features: string
    status: string
  }[]
}

describe('syncExtractionAssets', () => {
  it('creates scene/prop assets with prompts, plus a night variant pointing at the base', () => {
    const { db } = setup()
    const result = syncExtractionAssets(db, extraction())
    expect(result).toMatchObject({ scenes: 2, props: 2, nightVariants: 1 })

    const rows = assets(db)
    const day = rows.find((row) => row.kind === 'scene' && row.name === '客厅')
    const night = rows.find((row) => row.kind === 'scene' && row.name === '客厅·夜')
    const lane = rows.find((row) => row.kind === 'scene' && row.name === '巷口')
    expect(day).toBeTruthy()
    expect(lane).toBeTruthy()
    expect(night).toBeTruthy()
    expect(parseAssetFeatures(day?.features)).toMatchObject({
      prompt: '1990年代中国北方小城客厅，白天，木家具，暖光',
      timeOfDay: ['day', 'night']
    })
    expect(parseAssetFeatures(night?.features)).toMatchObject({
      variant: 'night',
      baseAssetId: day?.id,
      timeOfDay: ['night']
    })
    expect(String(parseAssetFeatures(night?.features)['prompt'])).toContain('与参考图完全相同的构图')
    expect(rows.filter((row) => row.kind === 'prop').map((row) => row.name).sort()).toEqual(['搪瓷缸', '油纸伞'].sort())
    // 只写提示词，不生成图片
    expect(rows.every((row) => JSON.parse(row.images).length === 0)).toBe(true)
    expect(rows.every((row) => row.status === 'missing')).toBe(true)
    db.close()
  })

  it('is idempotent and keeps existing images untouched', () => {
    const { db } = setup()
    syncExtractionAssets(db, extraction())
    const day = assets(db).find((row) => row.kind === 'scene' && row.name === '客厅')!
    db.prepare('UPDATE asset SET images = ?, status = ? WHERE id = ?').run(
      JSON.stringify([{ path: '资产/scene/客厅.png', sha256: '0'.repeat(64), bytes: 1 }]),
      'ready',
      day.id
    )

    const again = syncExtractionAssets(db, extraction())
    expect(again).toMatchObject({ scenes: 0, props: 0, nightVariants: 0, updated: 0 })
    const after = assets(db).find((row) => row.id === day.id)!
    expect(JSON.parse(after.images)).toHaveLength(1)
    expect(after.status).toBe('ready')
    expect(parseAssetFeatures(after.features)['prompt']).toContain('客厅')
    expect(assets(db)).toHaveLength(5)
    db.close()
  })

  it('does not create assets for legacy extractions without prompts/props', () => {
    const { db } = setup()
    const result = syncExtractionAssets(
      db,
      extraction({
        scenes: [{ name: '客厅' }],
        props: undefined
      })
    )
    expect(result).toMatchObject({ scenes: 0, props: 0, nightVariants: 0 })
    expect(assets(db)).toHaveLength(0)
    db.close()
  })

  it('generates night-only scenes directly on the base asset without a ·夜 variant', () => {
    const { db } = setup()
    const result = syncExtractionAssets(
      db,
      extraction({
        scenes: [{ name: '客厅', prompt: '客厅，木家具，暖光', timeOfDay: ['night'] }],
        props: []
      })
    )
    expect(result).toMatchObject({ scenes: 1, props: 0, nightVariants: 0 })
    const rows = assets(db)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.name).toBe('客厅')
    const features = parseAssetFeatures(rows[0]!.features)
    expect(features['prompt']).toContain('夜晚')
    expect(features['timeOfDay']).toEqual(['night'])
    db.close()
  })
})
