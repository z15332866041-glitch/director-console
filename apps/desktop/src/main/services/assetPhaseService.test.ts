import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { Phase } from '@dc/contracts'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { createAssetPhaseService } from './assetPhaseService'
import { parseAssetFeatures } from './extractionAssetSync'
import { createImageService } from './imageService'
import type { ImageGenProvider } from './imageService'
import { STORY_STYLE_KEY } from './storySetting'
import { initRepo } from './workspaceService'

function setup(): { db: DatabaseSync; dir: string } {
  const root = mkdtempSync(join(tmpdir(), 'dc-phase-'))
  const dir = join(root, 'proj')
  const db = openDatabase(join(dir, DB_DIR, DB_FILE))
  // imageService 每次生成都会 commitAll，测试项目也要是 git 仓库
  initRepo(dir)
  db.prepare('INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    'p-1',
    '剧',
    dir,
    '16:9',
    24,
    new Date().toISOString()
  )
  db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    STORY_STYLE_KEY,
    JSON.stringify({ id: 'realistic', name: '真人写实', prompt: '全剧风格：真人写实摄影，自然光。' })
  )
  db.prepare(
    "INSERT INTO setting (key, value) VALUES ('story.setting', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(JSON.stringify({ era: '1990年代', country: '中国', region: '北方小城' }))
  return { db, dir }
}

function phasesOfCharacter(): Phase[] {
  return [
    { id: 'A', name: '常态', order: 0, prompt: '四十岁男性，深灰夹克，短寸头' },
    { id: 'B', name: '受伤', order: 1, parentId: 'A', prompt: '左脸擦伤，夹克破口，脸色苍白', trigger: '受伤' },
    { id: 'D', name: '重伤', order: 2, parentId: 'B', prompt: '绷带缠头，血迹干涸，站立不稳', trigger: '重伤' }
  ]
}

function seedAsset(
  db: DatabaseSync,
  kind: 'character' | 'scene',
  name: string,
  phases: Phase[],
  images: { path: string; sha256: string; bytes: number; phaseId?: string }[] = []
): void {
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    `asset-${kind}-${name}`,
    'p-1',
    kind,
    name,
    '[]',
    JSON.stringify(images),
    JSON.stringify({ kind, prompt: '基准提示词', phases }),
    images.length ? 'ready' : 'missing'
  )
}

function fakeProvider(onPrompt?: (prompt: string) => void): ImageGenProvider & { calls: { prompt: string; references?: string[] }[] } {
  const calls: { prompt: string; references?: string[] }[] = []
  let count = 0
  return {
    id: 'fake-images',
    calls,
    async generate(req) {
      calls.push({ prompt: req.prompt, ...(req.references ? { references: req.references } : {}) })
      onPrompt?.(req.prompt)
      count++
      return { ok: true as const, data: { bytes: Buffer.from(`phase-image-${count}`), mime: 'image/png' } }
    }
  }
}

function assetRow(db: DatabaseSync, kind: string, name: string): { images: { path: string; phaseId?: string }[]; features: Record<string, unknown> } {
  const row = db.prepare('SELECT images, features FROM asset WHERE kind = ? AND name = ?').get(kind, name) as
    | { images: string; features: string }
    | undefined
  if (!row) throw new Error('asset missing')
  return { images: JSON.parse(row.images) as { path: string; phaseId?: string }[], features: parseAssetFeatures(row.features) }
}

describe('assetPhaseService', () => {
  it('generates a root phase with pure text prompt, keeping phases and recording phaseId', async () => {
    const { db, dir } = setup()
    seedAsset(db, 'character', '赵建飞', phasesOfCharacter())
    const provider = fakeProvider()
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    const result = await service.generatePhase({
      projectPath: dir,
      kind: 'character',
      name: '赵建飞',
      phaseId: 'A',
      provider
    })

    expect(result).toMatchObject({ phaseId: 'A', phaseName: '常态', references: 0 })
    expect(provider.calls[0]!.references).toEqual([])
    // 根阶段 = 阶段提示词 + 全剧风格 + 故事设定，纯文生图
    expect(provider.calls[0]!.prompt).toContain('四十岁男性，深灰夹克')
    expect(provider.calls[0]!.prompt).toContain('全剧风格：真人写实摄影')
    expect(provider.calls[0]!.prompt).toContain('故事设定：1990年代 · 中国 · 北方小城')
    expect(provider.calls[0]!.prompt).not.toContain('以参考图为基准')

    const row = assetRow(db, 'character', '赵建飞')
    expect(row.images).toHaveLength(1)
    expect(row.images[0]!.phaseId).toBe('A')
    // 生成不能丢掉阶段树
    expect((row.features['phases'] as unknown[]).length).toBe(3)
    expect((row.features['phaseImages'] as Record<string, string>).A).toBe(row.images[0]!.path)
    db.close()
  })

  it('blocks a child phase when its parent has no image, with an actionable Chinese error', async () => {
    const { db, dir } = setup()
    seedAsset(db, 'character', '赵建飞', phasesOfCharacter())
    const provider = fakeProvider()
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    await expect(
      service.generatePhase({ projectPath: dir, kind: 'character', name: '赵建飞', phaseId: 'B', provider })
    ).rejects.toThrow(/需要父阶段「常态」的图作参考，请先生成父阶段「常态」的图/)
    expect(provider.calls).toHaveLength(0)
    expect(assetRow(db, 'character', '赵建飞').images).toHaveLength(0)
    db.close()
  })

  it('generates A → B → D serially and uses the parent phase latest image as the only reference', async () => {
    const { db, dir } = setup()
    seedAsset(db, 'character', '赵建飞', phasesOfCharacter())
    const provider = fakeProvider()
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    // B 的父阶段 A 还没图：先被阻塞
    await expect(
      service.generatePhase({ projectPath: dir, kind: 'character', name: '赵建飞', phaseId: 'B', provider })
    ).rejects.toThrow(/需要父阶段「常态」的图作参考/)

    await service.generatePhase({ projectPath: dir, kind: 'character', name: '赵建飞', phaseId: 'A', provider })
    const bResult = await service.generatePhase({ projectPath: dir, kind: 'character', name: '赵建飞', phaseId: 'B', provider })
    const dResult = await service.generatePhase({ projectPath: dir, kind: 'character', name: '赵建飞', phaseId: 'D', provider })

    const rowAfterA = assetRow(db, 'character', '赵建飞')
    const aImage = rowAfterA.images.find((image) => image.phaseId === 'A')!
    expect(bResult.references).toBe(1)
    expect(provider.calls[1]!.references).toEqual([resolve(dir, aImage.path)])
    expect(provider.calls[1]!.prompt).toContain('保持父阶段「常态」的长相、脸型、发型、体型与服装结构完全一致')
    expect(provider.calls[1]!.prompt).toContain('仅改：左脸擦伤，夹克破口')

    const rowAfterB = assetRow(db, 'character', '赵建飞')
    const bImage = rowAfterB.images.find((image) => image.phaseId === 'B')!
    expect(dResult.references).toBe(1)
    // D 的参考图必须是 B 的图（不是 A）
    expect(provider.calls[2]!.references).toEqual([resolve(dir, bImage.path)])
    expect(provider.calls[2]!.prompt).toContain('保持父阶段「受伤」')
    expect(provider.calls[2]!.prompt).toContain('仅改：绷带缠头')
    db.close()
  })

  it('one-click tree generation is serial (root first), skips existing images and does not stop on failures', async () => {
    const { db, dir } = setup()
    const phases: Phase[] = [
      { id: 'A', name: '常态', order: 0, prompt: 'A提示词' },
      { id: 'B', name: '受伤', order: 1, parentId: 'A', prompt: 'B提示词', trigger: '受伤' },
      { id: 'D', name: '重伤', order: 2, parentId: 'B', prompt: 'D提示词' },
      { id: 'C', name: '西装', order: 3, parentId: 'A', prompt: 'C提示词' }
    ]
    seedAsset(db, 'character', '赵建飞', phases)
    const provider = fakeProvider((prompt) => {
      if (prompt.includes('D提示词')) throw new Error('mock 生图失败')
    })
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    const summary = await service.generateTree({ projectPath: dir, kind: 'character', name: '赵建飞', provider })

    expect(summary.items.map((item) => [item.phaseName, item.status])).toEqual([
      ['常态', 'generated'],
      ['受伤', 'generated'],
      ['重伤', 'failed'],
      ['西装', 'generated']
    ])
    expect(summary).toMatchObject({ total: 4, generated: 3, failed: 1, skipped: 0 })
    // 失败不影响其它分支；C 是 A 的另一条分支，仍然生成
    const row = assetRow(db, 'character', '赵建飞')
    expect(row.images.map((image) => image.phaseId)).toEqual(['A', 'B', 'C'])

    // 第二次一键：已有的跳过，不再重复烧钱；D 仍然失败（没有图，会重试）
    const again = await service.generateTree({ projectPath: dir, kind: 'character', name: '赵建飞', provider })
    expect(again).toMatchObject({ total: 4, generated: 0, failed: 1, skipped: 3 })
    db.close()
  })

  it('supports scene phase trees with the scene-specific keep-composition constraint', async () => {
    const { db, dir } = setup()
    seedAsset(db, 'scene', '客厅', [
      { id: 'S0', name: '常态', order: 0, prompt: '木家具，暖光，水泥地' },
      { id: 'S1', name: '被砸毁', order: 1, parentId: 'S0', prompt: '家具翻倒，玻璃碎裂，墙面破洞', trigger: '砸' }
    ])
    const provider = fakeProvider()
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    const root = await service.generatePhase({ projectPath: dir, kind: 'scene', name: '客厅', phaseId: 'S0', provider })
    expect(root.references).toBe(0)
    const child = await service.generatePhase({ projectPath: dir, kind: 'scene', name: '客厅', phaseId: 'S1', provider })
    expect(child.references).toBe(1)
    expect(provider.calls[1]!.prompt).toContain('保持父阶段「常态」的构图、机位、建筑与陈设位置完全一致')
    db.close()
  })

  it('rejects unknown asset / phase ids with Chinese messages', async () => {
    const { db, dir } = setup()
    seedAsset(db, 'character', '赵建飞', phasesOfCharacter())
    const provider = fakeProvider()
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })
    await expect(
      service.generatePhase({ projectPath: dir, kind: 'character', name: '不存在', phaseId: 'A', provider })
    ).rejects.toThrow(/找不到角色资产「不存在」/)
    await expect(
      service.generatePhase({ projectPath: dir, kind: 'character', name: '赵建飞', phaseId: 'missing', provider })
    ).rejects.toThrow(/找不到阶段：missing/)
    db.close()
  })

  it('saves manual phase trees (add / rename / prompt+trigger) with parent-first order', () => {
    const { db, dir } = setup()
    seedAsset(db, 'character', '赵建飞', [])
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    const saved = service.savePhases({
      projectPath: dir,
      assetId: 'asset-character-赵建飞',
      phases: [
        { id: 'A', name: '常态', prompt: '四十岁男性' },
        { id: 'B', name: '受伤', parentId: 'A', prompt: '左脸擦伤', trigger: '受伤、绷带' },
        { id: 'C', name: '西装', parentId: 'A', prompt: '深色西装' }
      ]
    })

    expect(saved.phases.map((phase) => [phase.name, phase.order])).toEqual([
      ['常态', 0],
      ['受伤', 1],
      ['西装', 2]
    ])
    expect(saved.phases.find((phase) => phase.name === '受伤')?.trigger).toBe('受伤、绷带')
    expect(saved.phases.find((phase) => phase.id === 'C')?.parentId).toBe('A')
    // 手动阶段不受自动抽取软限影响
    const many = Array.from({ length: 12 }, (_, index) => ({
      id: `P${index}`,
      name: `阶段${index}`,
      ...(index > 0 ? { parentId: `P${index - 1}` } : {}),
      prompt: `p${index}`
    }))
    expect(service.savePhases({ projectPath: dir, assetId: 'asset-character-赵建飞', phases: many }).phases).toHaveLength(12)
    db.close()
  })

  it('refuses deleting a phase that still has children', () => {
    const { db, dir } = setup()
    seedAsset(db, 'character', '赵建飞', phasesOfCharacter())
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    // 删掉 B 但留下 D（D.parentId=B）→ 父阶段不存在，拒绝
    expect(() =>
      service.savePhases({
        projectPath: dir,
        assetId: 'asset-character-赵建飞',
        phases: [
          { id: 'A', name: '常态', prompt: '四十岁男性' },
          { id: 'D', name: '重伤', parentId: 'B', prompt: '绷带缠头' }
        ]
      })
    ).toThrow(/父阶段不存在/)

    // 子树整体删除允许：只留 A
    const kept = service.savePhases({
      projectPath: dir,
      assetId: 'asset-character-赵建飞',
      phases: [{ id: 'A', name: '常态', prompt: '四十岁男性' }]
    })
    expect(kept.phases.map((phase) => phase.id)).toEqual(['A'])
    db.close()
  })

  it('sets a cover phase, rejects unknown covers and prunes deleted phase image indexes', () => {
    const { db, dir } = setup()
    seedAsset(db, 'character', '赵建飞', phasesOfCharacter(), [
      { path: '资产/character/a.png', sha256: 'a', bytes: 1, phaseId: 'A' },
      { path: '资产/character/d.png', sha256: 'd', bytes: 1, phaseId: 'D' }
    ])
    db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(
      JSON.stringify({
        phases: phasesOfCharacter(),
        phaseImages: { A: '资产/character/a.png', D: '资产/character/d.png' }
      }),
      'asset-character-赵建飞'
    )
    const service = createAssetPhaseService({ getDb: () => db, images: createImageService({ getDb: () => db }) })

    const saved = service.savePhases({
      projectPath: dir,
      assetId: 'asset-character-赵建飞',
      phases: phasesOfCharacter().map((phase) => ({
        id: phase.id,
        name: phase.name,
        ...(phase.parentId ? { parentId: phase.parentId } : {}),
        prompt: phase.prompt,
        ...(phase.trigger ? { trigger: phase.trigger } : {})
      })),
      coverPhaseId: 'D'
    })
    expect(saved.coverPhaseId).toBe('D')

    // 删除叶子 D：阶段图索引同步清掉，图本身仍在 images 里
    const pruned = service.savePhases({
      projectPath: dir,
      assetId: 'asset-character-赵建飞',
      phases: [
        { id: 'A', name: '常态', prompt: '四十岁男性' },
        { id: 'B', name: '受伤', parentId: 'A', prompt: '左脸擦伤' }
      ]
    })
    expect(pruned.phases).toHaveLength(2)
    const row = assetRow(db, 'character', '赵建飞')
    expect(row.features['coverPhaseId']).toBeUndefined()
    expect((row.features['phaseImages'] as Record<string, string>).D).toBeUndefined()
    expect((row.features['phaseImages'] as Record<string, string>).A).toBe('资产/character/a.png')
    expect(row.images).toHaveLength(2)

    expect(() =>
      service.savePhases({
        projectPath: dir,
        assetId: 'asset-character-赵建飞',
        phases: [{ id: 'A', name: '常态', prompt: 'x' }],
        coverPhaseId: 'D'
      })
    ).toThrow(/封面阶段不在阶段树里/)
    db.close()
  })
})
