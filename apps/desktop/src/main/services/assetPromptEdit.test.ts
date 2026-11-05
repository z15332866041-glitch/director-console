import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { initRepo } from './workspaceService'
import { createAssetService } from './assetService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-prompt-'))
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
  initRepo(dir)
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'asset-scene-客厅',
    'p-1',
    'scene',
    '客厅',
    '[]',
    '[]',
    JSON.stringify({ prompt: '旧提示词', timeOfDay: ['day'], kind: 'scene' }),
    'missing'
  )
  return { db, dir, assets: createAssetService({ getDb: () => db }) }
}

describe('assetService.setPrompt', () => {
  it('updates features.prompt without touching images or other features', () => {
    const { db, dir, assets } = setup()
    const updated = assets.setPrompt({ projectPath: dir, assetId: 'asset-scene-客厅', prompt: '1990年代客厅，白天，木家具' })
    expect(updated.features).toMatchObject({
      prompt: '1990年代客厅，白天，木家具',
      timeOfDay: ['day'],
      kind: 'scene'
    })
    const listed = assets.list({ projectPath: dir }).find((asset) => asset.id === 'asset-scene-客厅')
    expect(listed?.features['prompt']).toBe('1990年代客厅，白天，木家具')
    expect(listed?.images).toEqual([])
    db.close()
  })
})
