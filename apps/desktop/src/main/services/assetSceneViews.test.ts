import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { createImageService } from './imageService'
import type { ImageGenProvider } from './imageService'
import { createSceneViewsService } from './assetSceneViews'
import { initRepo } from './workspaceService'

function setup(): { db: DatabaseSync; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dc-sceneviews-'))
  const dir = join(root, 'proj')
  const db = openDatabase(join(dir, DB_DIR, DB_FILE))
  initRepo(dir)
  db.prepare('INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    'p-1',
    '剧',
    dir,
    '16:9',
    24,
    new Date().toISOString()
  )
  writeFileSync(join(dir, 'base.png'), Buffer.from('base-image'))
  return { db, dir }
}

function seedScene(db: DatabaseSync, withImage: boolean): void {
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'scene-1',
    'p-1',
    'scene',
    '便利店门口',
    '[]',
    JSON.stringify(withImage ? [{ path: 'base.png', sha256: 'x', bytes: 10 }] : []),
    JSON.stringify({ prompt: '夜晚便利店门口，卷帘门，暖黄灯' }),
    withImage ? 'ready' : 'draft'
  )
}

function provider(calls: { prompt: string; references?: string[]; ratio?: string }[]): ImageGenProvider {
  return {
    id: 'mock',
    async generate(req) {
      calls.push(req)
      return { ok: true, data: { bytes: Buffer.from(`img-${calls.length}`), mime: 'image/png' } }
    }
  }
}

describe('场景四视图（备用）', () => {
  it('复用现有主图，生成对向/俯视/45°，全部落在场景子目录', async () => {
    const { db, dir } = setup()
    seedScene(db, true)
    const calls: { prompt: string; references?: string[]; ratio?: string }[] = []
    const images = createImageService({ getDb: () => db })
    const svc = createSceneViewsService({ getDb: () => db, images })
    const r = await svc.generate({ projectPath: dir, name: '便利店门口', provider: provider(calls) })

    expect(calls).toHaveLength(3)
    expect(calls.map((c) => c.references?.[0]).every((ref) => ref?.includes('01-main.png'))).toBe(true)
    expect(r.views.map((v) => v.role)).toEqual(['main', 'reverse', 'top', 'oblique'])
    for (const view of r.views) {
      expect(view.path).toContain('资产/场景/四视图/便利店门口/')
      expect(existsSync(join(dir, view.path))).toBe(true)
    }
    const row = db.prepare('SELECT features, images FROM asset WHERE id = ?').get('scene-1') as {
      features: string
      images: string
    }
    const features = JSON.parse(row.features) as { sceneViews: Record<string, string> }
    expect(Object.keys(features.sceneViews).sort()).toEqual(['main', 'oblique', 'reverse', 'top'])
    expect(readFileSync(join(dir, features.sceneViews['main']!))).toEqual(Buffer.from('base-image'))
    // 场景图走项目画幅（16:9），尺寸档位 2K
    expect(calls[0]?.ratio).toBe('16:9')
  })

  it('没有场景图时先生成主视图，再以主图生成另外三张', async () => {
    const { db, dir } = setup()
    seedScene(db, false)
    const calls: { prompt: string; references?: string[]; ratio?: string }[] = []
    const images = createImageService({ getDb: () => db })
    const svc = createSceneViewsService({ getDb: () => db, images })
    const r = await svc.generate({ projectPath: dir, name: '便利店门口', provider: provider(calls) })
    expect(calls).toHaveLength(4)
    expect(calls[0]?.references ?? []).toHaveLength(0)
    expect(calls[1]?.references?.[0]?.replace(/\\/g, '/')).toContain(r.views[0]?.path ?? '')
    expect(r.views).toHaveLength(4)
  })

  it('场景不存在时报错', async () => {
    const { db, dir } = setup()
    const images = createImageService({ getDb: () => db })
    const svc = createSceneViewsService({ getDb: () => db, images })
    await expect(svc.generate({ projectPath: dir, name: '不存在', provider: provider([]) })).rejects.toThrow(/找不到场景/)
  })
})
