import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { ScriptExtraction } from '@dc/contracts'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import {
  collectExistingAssetNamesForPrompt,
  parseAssetFeatures,
  similarAssetNameScore,
  syncExtractionAssets
} from './extractionAssetSync'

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
  it('名字只是空格/全角括号写法不同，不重复建资产（每次拆解都会重跑）', () => {
    const { db } = setup()
    syncExtractionAssets(db, extraction())
    const before = assets(db).length
    const again = syncExtractionAssets(
      db,
      extraction({
        scenes: [{ name: '客 厅', prompt: '夜里亮着灯，木家具反光', timeOfDay: ['day'] }],
        props: [{ name: '搪瓷 缸', prompt: '白底蓝边搪瓷缸，掉瓷' }]
      })
    )
    expect(again.scenes).toBe(0)
    expect(again.props).toBe(0)
    const rows = assets(db)
    expect(rows.length).toBe(before)
    const living = rows.find((r) => r.kind === 'scene' && r.name === '客厅')
    expect(parseAssetFeatures(living?.features)).toMatchObject({ prompt: '夜里亮着灯，木家具反光' })
  })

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

describe('syncExtractionAssets phases', () => {
  it('creates a character asset with phases even when it has no image', () => {
    const { db } = setup()
    const result = syncExtractionAssets(
      db,
      extraction({
        scenes: [],
        props: [],
        characters: [
          {
            name: '赵建飞',
            aliases: [],
            phases: [
              { name: '常态', prompt: '四十岁男性，深灰夹克，短寸头' },
              { name: '受伤', prompt: '左脸擦伤，夹克破口，脸色苍白', parentName: '常态', trigger: '受伤' }
            ]
          }
        ]
      })
    )
    expect(result).toMatchObject({ characters: 1, phases: 2 })
    const row = assets(db).find((asset) => asset.kind === 'character' && asset.name === '赵建飞')
    expect(row).toBeTruthy()
    expect(JSON.parse(row!.images)).toEqual([])
    const phases = parseAssetFeatures(row!.features)['phases'] as { id: string; name: string; parentId?: string; trigger?: string }[]
    expect(phases.map((phase) => phase.name)).toEqual(['常态', '受伤'])
    expect(phases[1]!.parentId).toBe(phases[0]!.id)
    expect(phases[1]!.trigger).toBe('受伤')
    db.close()
  })

  it('keeps existing/manual phases and never overwrites their prompt, and adds new ones after them', () => {
    const { db } = setup()
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'asset-char',
      'p-1',
      'character',
      '赵建飞',
      '[]',
      '[]',
      JSON.stringify({
        kind: 'character',
        phases: [
          { id: 'manual-root', name: '常态', order: 0, prompt: '用户手改的常态提示词' },
          { id: 'manual-extra', name: '西装', order: 1, prompt: '用户手加的西装阶段' }
        ]
      }),
      'missing'
    )
    const result = syncExtractionAssets(
      db,
      extraction({
        scenes: [],
        props: [],
        characters: [
          {
            name: '赵建飞',
            aliases: [],
            phases: [
              { name: '常态', prompt: '自动抽取的常态提示词（不应覆盖）' },
              { name: '受伤', prompt: '左脸擦伤，夹克破口', parentName: '常态', trigger: '受伤' }
            ]
          }
        ]
      })
    )
    expect(result.phases).toBe(1)
    const row = assets(db).find((asset) => asset.id === 'asset-char')!
    const phases = parseAssetFeatures(row.features)['phases'] as {
      id: string
      name: string
      order: number
      parentId?: string
      prompt: string
    }[]
    expect(phases.map((phase) => phase.id)).toEqual(['manual-root', 'manual-extra', expect.any(String)])
    expect(phases[0]!.prompt).toBe('用户手改的常态提示词')
    expect(phases[1]!.prompt).toBe('用户手加的西装阶段')
    expect(phases[2]!.name).toBe('受伤')
    expect(phases[2]!.parentId).toBe('manual-root')
    expect(phases[2]!.order).toBeGreaterThan(phases[1]!.order)
    db.close()
  })

  it('caps automatic phases at character 9 / npc 2 / scene 3 and never trims manual phases', () => {
    const { db } = setup()
    const roots = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({ name: `${prefix}${index}`, prompt: `${prefix}提示词${index}` }))
    // NPC：角色表里是 npc，自动阶段只留 2 个
    db.prepare(
      'INSERT INTO character (id, project_id, name, aliases, importance) VALUES (?, ?, ?, ?, ?)'
    ).run('c-npc', 'p-1', '保安', '[]', 'npc')
    syncExtractionAssets(
      db,
      extraction({
        scenes: [{ name: '客厅', prompt: '客厅，木家具', phases: roots('场景', 5) }],
        props: [],
        characters: [
          { name: '赵建飞', aliases: [], phases: roots('主角', 12) },
          { name: '保安', aliases: [], phases: roots('NPC', 5) }
        ]
      })
    )
    const rows = assets(db)
    const lead = rows.find((row) => row.kind === 'character' && row.name === '赵建飞')!
    const npc = rows.find((row) => row.kind === 'character' && row.name === '保安')!
    const scene = rows.find((row) => row.kind === 'scene' && row.name === '客厅')!
    expect((parseAssetFeatures(lead.features)['phases'] as unknown[]).length).toBe(9)
    expect((parseAssetFeatures(npc.features)['phases'] as unknown[]).length).toBe(2)
    expect((parseAssetFeatures(scene.features)['phases'] as unknown[]).length).toBe(3)

    // 手动已超过上限：再次同步不裁剪，也不回删
    const scenePhaseIds = (parseAssetFeatures(scene.features)['phases'] as { id: string }[]).map((phase) => phase.id)
    syncExtractionAssets(
      db,
      extraction({
        scenes: [{ name: '客厅', prompt: '客厅，木家具', phases: roots('场景', 5) }],
        props: [],
        characters: []
      })
    )
    const after = assets(db).find((row) => row.id === scene.id)!
    const afterIds = (parseAssetFeatures(after.features)['phases'] as { id: string }[]).map((phase) => phase.id)
    expect(afterIds).toEqual(scenePhaseIds)
    db.close()
  })

  it('manual saves bypass the soft cap (autoLimits:false) so users can exceed 9/2/3', () => {
    const { db } = setup()
    const roots = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({ name: `${prefix}${index}`, prompt: `${prefix}提示词${index}` }))
    const manual = extraction({
      scenes: [{ name: '客厅', prompt: '客厅，木家具', phases: roots('场景', 5) }],
      props: [],
      characters: [{ name: '赵建飞', aliases: [], phases: roots('手改', 12) }]
    })
    syncExtractionAssets(db, manual, { autoLimits: false })
    const rows = assets(db)
    const lead = rows.find((row) => row.kind === 'character' && row.name === '赵建飞')!
    const scene = rows.find((row) => row.kind === 'scene' && row.name === '客厅')!
    expect((parseAssetFeatures(lead.features)['phases'] as unknown[]).length).toBe(12)
    expect((parseAssetFeatures(scene.features)['phases'] as unknown[]).length).toBe(5)
    db.close()
  })

  it('keeps the tree order A → B → D and drops children whose parent was cut by the cap', () => {
    const { db } = setup()
    const roots = (prefix: string, count: number, offset = 0) =>
      Array.from({ length: count }, (_, index) => ({ name: `${prefix}${index + offset}`, prompt: `${prefix}提示词` }))
    syncExtractionAssets(
      db,
      extraction({
        scenes: [],
        props: [],
        characters: [
          {
            name: '赵建飞',
            aliases: [],
            phases: [
              { name: 'A', prompt: 'A提示词' },
              { name: 'B', prompt: 'B提示词', parentName: 'A' },
              { name: 'D', prompt: 'D提示词', parentName: 'B' },
              { name: 'E', prompt: 'E提示词', parentName: 'D' },
              { name: 'F', prompt: 'F提示词', parentName: 'E' },
              { name: 'G', prompt: 'G提示词', parentName: 'F' },
              { name: 'H', prompt: 'H提示词', parentName: 'G' },
              { name: 'I', prompt: 'I提示词', parentName: 'H' },
              { name: 'J', prompt: 'J提示词', parentName: 'I' },
              { name: 'Z', prompt: 'Z提示词', parentName: 'J' },
              ...roots('R', 2, 1)
            ]
          }
        ]
      })
    )
    const row = assets(db).find((asset) => asset.kind === 'character' && asset.name === '赵建飞')!
    const phases = parseAssetFeatures(row.features)['phases'] as { name: string; parentId?: string }[]
    expect(phases.map((phase) => phase.name)).toEqual(['A', 'B', 'D', 'E', 'F', 'G', 'H', 'I', 'J'])
    expect(phases.map((phase) => phase.parentId).filter(Boolean).length).toBe(8)
    // Z 的父阶段 J 在边界之内，但新增已达 9 上限，Z 不再加入，也不造悬空节点
    expect(phases.some((phase) => phase.name === 'Z')).toBe(false)
    db.close()
  })

  it('场景与道具变体名（门头外/正门外、细框圆眼镜/大圆框眼镜）复用已有资产并补录别名，不制造重复占位', () => {
    const { db } = setup()
    // 已有带图场景「山西瑞康门店外」和道具「透明大圆框眼镜」
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'scene-ready',
      'p-1',
      'scene',
      '山西瑞康门店外',
      '[]',
      JSON.stringify([{ path: '资产/scene/门头.png', sha256: 'a'.repeat(64), bytes: 100 }]),
      JSON.stringify({ prompt: '门头外', source: 'extraction', kind: 'scene' }),
      'ready'
    )
    syncExtractionAssets(
      db,
      extraction({
        scenes: [{ name: '山西瑞康门店门头外', prompt: '门头外新描述', timeOfDay: ['day'] }],
        props: [{ name: '透明大圆框眼镜', prompt: '透明大圆框眼镜特写' }]
      })
    )
    const r2 = syncExtractionAssets(
      db,
      extraction({
        scenes: [{ name: '山西瑞康门店门头正门外', prompt: '正门外新描述', timeOfDay: ['day'] }],
        props: [
          { name: '透明细框圆眼镜', prompt: '透明细框圆眼镜特写' },
          { name: '透明细边圆框眼镜', prompt: '透明细边圆框眼镜特写' }
        ]
      })
    )
    expect(r2.scenes).toBe(0)
    expect(r2.props).toBe(0)
    const rows = assets(db)
    expect(rows.filter((r) => r.kind === 'scene')).toHaveLength(1)
    expect(rows.filter((r) => r.kind === 'prop')).toHaveLength(1)
    const sceneRow = db.prepare('SELECT aliases FROM asset WHERE id = ?').get('scene-ready') as { aliases: string }
    expect(JSON.parse(sceneRow.aliases)).toEqual(
      expect.arrayContaining(['山西瑞康门店门头外', '山西瑞康门店门头正门外'])
    )
    db.close()
  })

  it('语义冲突（室内外、前后、互斥颜色、不同物件）绝不误合并', () => {
    expect(similarAssetNameScore('山西瑞康门店外', '山西瑞康门店内')).toBe(0)
    expect(similarAssetNameScore('超市前门', '超市后门')).toBe(0)
    expect(similarAssetNameScore('白色电动车', '黑色电动车')).toBe(0)
    expect(similarAssetNameScore('复古眼镜', '太阳眼镜')).toBe(0)
    expect(similarAssetNameScore('客厅', '客厅·夜')).toBe(0)
    expect(similarAssetNameScore('山西瑞康门店外', '山西瑞康门店门头正门外')).toBeGreaterThan(0)
    expect(similarAssetNameScore('透明大圆框眼镜', '透明细边圆框眼镜')).toBeGreaterThan(0)
  })

  it('collectExistingAssetNamesForPrompt 排除夜变体、优先有图并折叠历史脏重复', () => {
    const { db } = setup()
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      's-dirty',
      'p-1',
      'scene',
      '山西瑞康门店门头正门外',
      '[]',
      '[]',
      JSON.stringify({ source: 'extraction', kind: 'scene' }),
      'missing'
    )
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      's-ready',
      'p-1',
      'scene',
      '山西瑞康门店外',
      '[]',
      JSON.stringify([{ path: '资产/scene/a.png', sha256: '1'.repeat(64), bytes: 1 }]),
      JSON.stringify({ source: 'extraction', kind: 'scene' }),
      'ready'
    )
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      's-night',
      'p-1',
      'scene',
      '山西瑞康门店外·夜',
      '[]',
      '[]',
      JSON.stringify({ source: 'extraction', kind: 'scene', variant: 'night' }),
      'missing'
    )
    const names = collectExistingAssetNamesForPrompt(db)
    expect(names.scenes).toEqual(['山西瑞康门店外'])
    db.close()
  })
})

describe('syncExtractionAssets 角色资产需求', () => {
  it('没有阶段树的角色也要建资产需求（旁白除外）', () => {
    const { db } = setup()
    const result = syncExtractionAssets(
      db,
      extraction({
        scenes: [],
        props: [],
        characters: [
          { name: '林晚', aliases: ['林姐'], appearance: '中国人，东亚面孔，32岁女性，齐肩黑发低马尾' },
          { name: '王姐', aliases: [], appearance: '中国人，东亚面孔，四十多岁女性，烫卷短发' },
          { name: '旁白', aliases: [], appearance: '四十岁上下男性旁白' }
        ]
      })
    )
    expect(result).toMatchObject({ characters: 2, phases: 0 })
    const rows = assets(db)
    expect(rows.map((row) => `${row.kind}:${row.name}`).sort()).toEqual(['character:林晚', 'character:王姐'])
    const lead = rows.find((row) => row.name === '林晚')!
    expect(parseAssetFeatures(lead.features)).toMatchObject({
      kind: 'character',
      source: 'extraction',
      appearance: '中国人，东亚面孔，32岁女性，齐肩黑发低马尾',
      prompt: '中国人，东亚面孔，32岁女性，齐肩黑发低马尾'
    })
    expect(JSON.parse(lead.images)).toEqual([])
    expect(lead.status).toBe('missing')
    db.close()
  })

  it('重抽不会把无阶段的角色占位当过期资产删掉', () => {
    const { db } = setup()
    const ex = extraction({
      scenes: [],
      props: [],
      characters: [{ name: '林晚', aliases: [], appearance: '中国人，东亚面孔，32岁女性' }]
    })
    db.prepare('INSERT INTO script_doc (id, project_id, src_path, kind, structured) VALUES (?, ?, ?, ?, ?)').run(
      'doc-1',
      'p-1',
      '剧本/正文.md',
      'md',
      JSON.stringify({
        raw: '原文',
        scenes: [{ index: 1, title: '全文', text: '原文' }],
        stats: { chars: 2, scenes: 1 },
        extraction: ex
      })
    )
    const first = syncExtractionAssets(db, ex, { pruneStale: true })
    expect(first).toMatchObject({ characters: 1, pruned: 0 })
    const again = syncExtractionAssets(db, ex, { pruneStale: true })
    expect(again).toMatchObject({ characters: 0, pruned: 0 })
    expect(assets(db).filter((row) => row.kind === 'character')).toHaveLength(1)
    db.close()
  })

  it('已生成设定图的角色：回填外形但不覆盖生图提示词', () => {
    const { db } = setup()
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'asset-char',
      'p-1',
      'character',
      '林晚',
      '[]',
      JSON.stringify([{ path: '资产/character/林晚.png', sha256: '0'.repeat(64), bytes: 1 }]),
      JSON.stringify({ kind: 'character', prompt: '生图时的真实提示词', provider: 'agnes' }),
      'ready'
    )
    const result = syncExtractionAssets(
      db,
      extraction({
        scenes: [],
        props: [],
        characters: [{ name: '林晚', aliases: [], appearance: '中国人，东亚面孔，32岁女性' }]
      })
    )
    expect(result).toMatchObject({ characters: 0 })
    const row = assets(db).find((asset) => asset.id === 'asset-char')!
    const features = parseAssetFeatures(row.features)
    expect(features['prompt']).toBe('生图时的真实提示词')
    expect(features['appearance']).toBe('中国人，东亚面孔，32岁女性')
    expect(row.status).toBe('ready')
    db.close()
  })
})
