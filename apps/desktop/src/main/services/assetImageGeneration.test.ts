import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { NIGHT_SCENE_PROMPT_CONSTRAINT } from '@dc/contracts'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { createAssetImageGenerationService, planMissingAssetImages } from './assetImageGeneration'
import type { ImageGenProvider, ImageGenerateInput, ImageGenerateResult, ImageService } from './imageService'

interface SeedAsset {
  kind: 'scene' | 'prop'
  name: string
  prompt?: string
  images?: string[]
  features?: Record<string, unknown>
}

function setup(seed: SeedAsset[]): { db: DatabaseSync; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dc-gen-'))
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
  for (const asset of seed) {
    const images = (asset.images ?? []).map((path) => ({ path, sha256: '0'.repeat(64), bytes: 1 }))
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      `asset-${asset.kind}-${asset.name}`,
      'p-1',
      asset.kind,
      asset.name,
      '[]',
      JSON.stringify(images),
      JSON.stringify({ ...(asset.prompt ? { prompt: asset.prompt } : {}), ...(asset.features ?? {}) }),
      images.length ? 'ready' : 'missing'
    )
  }
  return { db, dir }
}

const provider: ImageGenProvider = {
  id: 'fake',
  generate: async () => ({ ok: true, data: { bytes: Buffer.from([1]), mime: 'image/png' } })
}

/** 模拟真实 imageService：把生成的图追加回资产，夜图才能拿到刚生成的基准图。 */
function fakeImages(db: DatabaseSync, onCall?: (input: ImageGenerateInput) => void): ImageService & { calls: ImageGenerateInput[] } {
  const calls: ImageGenerateInput[] = []
  return {
    calls,
    async generate(input: ImageGenerateInput): Promise<ImageGenerateResult> {
      calls.push(input)
      onCall?.(input)
      const path = `资产/${input.kind}/${input.name}-${calls.length}.png`
      const row = db
        .prepare('SELECT id, images FROM asset WHERE kind = ? AND name = ?')
        .get(input.kind ?? '', input.name ?? '') as { id: string; images: string | null } | undefined
      if (row) {
        const images = row.images ? (JSON.parse(row.images) as unknown[]) : []
        images.push({ path, sha256: '1'.repeat(64), bytes: 1 })
        db.prepare('UPDATE asset SET images = ?, status = ? WHERE id = ?').run(JSON.stringify(images), 'ready', row.id)
      }
      return {
        assetId: row?.id ?? 'new',
        path,
        sha256: '1'.repeat(64),
        references: input.references?.length ?? 0,
        referencesUsed: input.references ?? []
      }
    }
  }
}

describe('planMissingAssetImages', () => {
  it('only picks scene/prop assets with no image and a prompt, in day → night → prop order', () => {
    const { db } = setup([
      { kind: 'scene', name: '客厅', prompt: '1990年代客厅，白天' },
      { kind: 'scene', name: '客厅·夜', prompt: '1990年代客厅；与参考图完全相同的构图，夜晚', features: { variant: 'night', baseAssetId: 'asset-scene-客厅' } },
      { kind: 'scene', name: '巷口', prompt: '县城巷口', images: ['资产/scene/巷口.png'] },
      { kind: 'scene', name: '卧室' },
      { kind: 'prop', name: '搪瓷缸', prompt: '白底蓝边搪瓷缸，掉瓷' },
      { kind: 'prop', name: '旧照片' }
    ])
    const { tasks, skipped } = planMissingAssetImages(db)
    expect(tasks.map((task) => task.name)).toEqual(['客厅', '客厅·夜', '搪瓷缸'])
    expect(tasks.map((task) => task.variant)).toEqual(['day', 'night', 'prop'])
    expect(tasks[1]?.baseAssetId).toBe('asset-scene-客厅')
    expect(tasks[2]?.prompt).toContain('纯白或透明背景')
    expect(skipped.map((item) => item.name)).toEqual(['卧室', '旧照片'])
    db.close()
  })
})

describe('assetImageGenerationService.generateMissing', () => {
  it('generates the day base first, then the night variant with the base image as reference', async () => {
    const { db, dir } = setup([
      { kind: 'scene', name: '客厅', prompt: '1990年代中国北方小城客厅，白天，木家具' },
      {
        kind: 'scene',
        name: '客厅·夜',
        prompt: '1990年代中国北方小城客厅；与参考图完全相同的构图，夜晚',
        features: { variant: 'night', baseAssetId: 'asset-scene-客厅' }
      },
      { kind: 'prop', name: '搪瓷缸', prompt: '白底蓝边搪瓷缸，掉瓷，1990年代' }
    ])
    const images = fakeImages(db)
    const service = createAssetImageGenerationService({ getDb: () => db, images })
    const summary = await service.generateMissing({ projectPath: dir, provider })

    expect(summary).toMatchObject({ total: 3, generated: 3, failed: 0 })
    expect(images.calls.map((call) => call.name)).toEqual(['客厅', '客厅·夜', '搪瓷缸'])
    // 夜图必须以基准图（刚生成的那张）为参考
    expect(images.calls[1]?.references).toEqual(['资产/scene/客厅-1.png'])
    expect(images.calls[1]?.prompt).toContain(NIGHT_SCENE_PROMPT_CONSTRAINT)
    expect(images.calls[2]?.prompt).toContain('纯白或透明背景')

    const scenes = db.prepare('SELECT name, images, features FROM asset WHERE kind = ? ORDER BY name').all('scene') as {
      name: string
      images: string
      features: string
    }[]
    expect(scenes.every((row) => JSON.parse(row.images).length === 1)).toBe(true)
    const night = scenes.find((row) => row.name === '客厅·夜')!
    expect(JSON.parse(night.features)).toMatchObject({ variant: 'night', baseAssetId: 'asset-scene-客厅' })
    // 第二遍没有可生成的
    expect(planMissingAssetImages(db).tasks).toEqual([])
    db.close()
  })

  it('keeps going when one image fails and reports the failure in the summary', async () => {
    const { db, dir } = setup([
      { kind: 'scene', name: '客厅', prompt: '客厅，白天' },
      {
        kind: 'scene',
        name: '客厅·夜',
        prompt: '客厅，夜晚',
        features: { variant: 'night', baseAssetId: 'asset-scene-客厅' }
      },
      { kind: 'prop', name: '搪瓷缸', prompt: '搪瓷缸' }
    ])
    const images = fakeImages(db, (input) => {
      if (input.name === '搪瓷缸') throw new Error('mock 生图失败')
    })
    const progress: string[] = []
    const service = createAssetImageGenerationService({ getDb: () => db, images })
    const summary = await service.generateMissing({
      projectPath: dir,
      provider,
      onProgress: (item) => progress.push(`${item.index}/${item.total}:${item.name}:${item.status}`)
    })
    expect(summary).toMatchObject({ total: 3, generated: 2, failed: 1 })
    expect(summary.items.find((item) => item.name === '搪瓷缸')).toMatchObject({
      status: 'failed',
      message: 'mock 生图失败'
    })
    expect(progress).toEqual(['1/3:客厅:generated', '2/3:客厅·夜:generated', '3/3:搪瓷缸:failed'])
    db.close()
  })

  it('fails a night variant without a base image instead of generating a wrong reference', async () => {
    const { db, dir } = setup([
      {
        kind: 'scene',
        name: '客厅·夜',
        prompt: '客厅，夜晚',
        features: { variant: 'night', baseAssetId: 'asset-scene-客厅' }
      }
    ])
    const images = fakeImages(db)
    const service = createAssetImageGenerationService({ getDb: () => db, images })
    const summary = await service.generateMissing({ projectPath: dir, provider })
    expect(summary).toMatchObject({ total: 1, generated: 0, failed: 1 })
    expect(summary.items[0]?.message).toContain('缺少基准图')
    expect(images.calls).toHaveLength(0)
    db.close()
  })
})
