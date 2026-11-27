import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import type { SegmentRefOverrideItem } from '@dc/contracts'
import { assertSegmentScene, createAssetService } from './assetService'
import type { AssetService } from './assetService'
import { createGenerationService } from './generationService'
import { createBatchService } from './batchService'
import { createProjectService } from './projectService'

interface Ctx {
  db: DatabaseSync
  dir: string
  assets: AssetService
  close: () => void
}

/** 用项目服务建库：commitAll 需要 git 仓库，直接 openDatabase 会让保存路径报 GIT_UNAVAILABLE。 */
function setup(): Ctx {
  const root = mkdtempSync(join(tmpdir(), 'dc-ref-override-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project

  // 真实项目至少有 1 条工作流档案；没有档案 enqueue 会被前置校验拦下（另有专门用例覆盖）
  const db0 = projects.getDb(project.path)!
  db0.prepare(
    "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping) VALUES ('wf-test', 'h3-9img', 'runninghub', '2117137894283505665', 'derive', '[]')"
  ).run()
  const db = projects.getDb(project.path)!
  const pid = projectId(db)
  db.prepare(
    `INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
     VALUES ('seg-1', ?, 1, 15, 362, 15.08, 0.5, 0.5, 14.08, '客厅', '[]', 'pending', 0)`
  ).run(pid)
  db.prepare(
    `INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker) VALUES
     ('shot-1', 'seg-1', 1, 10, '中景', '固定', '赵建飞站在客厅里', '我回来了。', '赵建飞')`
  ).run()
  db.prepare(
    'INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('rev-1', 'seg-1', 1, '1990年代客厅，暖光，赵建飞站在茶几旁', 's', 'minimax-h3', 'render')
  return {
    db,
    dir: project.path,
    assets: createAssetService({ getDb: (p) => projects.getDb(p) }),
    close: () => projects.close({ path: project.path })
  }
}

function projectId(db: DatabaseSync): string {
  return (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
}

function seedAsset(
  db: DatabaseSync,
  dir: string,
  id: string,
  kind: 'character' | 'scene' | 'prop',
  name: string,
  images: { file: string; phaseId?: string }[],
  features: Record<string, unknown> = {}
): void {
  const stored = images.map((image) => {
    const rel = `资产/${kind}/${image.file}`
    mkdirSync(join(dir, '资产', kind), { recursive: true })
    writeFileSync(join(dir, rel), Buffer.from(image.file))
    return {
      path: rel,
      sha256: '0'.repeat(64),
      bytes: image.file.length,
      ...(image.phaseId ? { phaseId: image.phaseId } : {})
    }
  })
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    id,
    projectId(db),
    kind,
    name,
    '[]',
    JSON.stringify(stored),
    JSON.stringify({ kind, ...features }),
    stored.length ? 'ready' : 'missing'
  )
}

/** 自动解析结果：场景「客厅」+ 说话人「赵建飞」= 2 张。 */
function seedAuto(db: DatabaseSync, dir: string): void {
  seedAsset(db, dir, 'asset-scene', 'scene', '客厅', [{ file: '客厅.png' }])
  seedAsset(db, dir, 'asset-char', 'character', '赵建飞', [{ file: '赵建飞.png' }])
  seedAsset(db, dir, 'asset-prop', 'prop', '搪瓷缸', [{ file: '搪瓷缸.png' }])
}

function ref(assetId: string, name: string, path: string, phaseId?: string): SegmentRefOverrideItem {
  return { assetId, name, path, ...(phaseId ? { phaseId } : {}) }
}

const SCENE = ref('asset-scene', '客厅', '资产/scene/客厅.png')
const CHAR = ref('asset-char', '赵建飞', '资产/character/赵建飞.png')
const PROP = ref('asset-prop', '搪瓷缸', '资产/prop/搪瓷缸.png')

describe('assetService manual ref override', () => {
  it('自动模式仍然是 场景 → 角色（2 张），refOverride 为空', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refs.map((item) => item.name)).toEqual(['客厅', '赵建飞'])
    expect(manifest.refOverride).toEqual([])
    expect(manifest.blocking).toBeUndefined()
    close()
  })

  it('手动图追加在自动结果之后：场景 → 角色 → 手动补充，按保存顺序去重', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    // 保存顺序故意与自动相反：道具 → 场景 → 角色；场景/角色与自动重复，只保留自动那条
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [PROP, SCENE, CHAR] })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refs.map((item) => item.path)).toEqual([
      '资产/scene/客厅.png',
      '资产/character/赵建飞.png',
      '资产/prop/搪瓷缸.png'
    ])
    expect(manifest.refs.map((item) => item.order)).toEqual([1, 2, 3])
    expect(manifest.refs.map((item) => item.source)).toEqual(['场景:客厅', '角色:赵建飞', '手动'])
    expect(manifest.refs.map((item) => item.manual)).toEqual([false, false, true])
    expect(manifest.refOverride).toHaveLength(3)
    expect(manifest.blocking).toBeUndefined()
    close()
  })

  it('失效项跳过并 warning，其余手动项保持顺序', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    // 先保存再删资产：库里留下的失效项要能跳过，而不是整段炸掉
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [SCENE, CHAR, PROP] })
    const saved = (db.prepare("SELECT ref_override FROM segment WHERE id = 'seg-1'").get() as { ref_override: string })
      .ref_override
    db.prepare("UPDATE segment SET ref_override = ? WHERE id = 'seg-1'").run(
      JSON.stringify([
        { assetId: 'asset-gone', name: '已删角色', path: '资产/character/gone.png' },
        ...(JSON.parse(saved) as unknown[])
      ])
    )
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refs.map((item) => item.path)).toEqual([
      '资产/scene/客厅.png',
      '资产/character/赵建飞.png',
      '资产/prop/搪瓷缸.png'
    ])
    expect(manifest.warnings.some((warning) => warning.includes('手动参考图失效'))).toBe(true)
    expect(manifest.blocking).toBeUndefined()
    close()
  })

  it('手动项全部失效时只 warning，自动结果仍然保留', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    db.prepare("UPDATE segment SET ref_override = ? WHERE id = 'seg-1'").run(
      JSON.stringify([{ assetId: 'asset-gone', name: '已删', path: '资产/character/gone.png' }])
    )
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refs.map((item) => item.name)).toEqual(['客厅', '赵建飞'])
    expect(manifest.blocking).toBeUndefined()
    expect(manifest.warnings.some((warning) => warning.includes('手动参考图失效'))).toBe(true)
    close()
  })

  it('文件缺失时 blocking 并提示重新选图（生成入口拒绝）', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [SCENE, CHAR] })
    rmSync(join(dir, '资产/character/赵建飞.png'))
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refs.map((item) => item.path)).toEqual(['资产/scene/客厅.png', '资产/character/赵建飞.png'])
    expect(manifest.refs[1]?.exists).toBe(false)
    expect(manifest.blocking?.code).toBe('MISSING_REF_FILE')
    expect(manifest.blocking?.message).toContain('请重新选图')
    expect(() => assertSegmentScene(db, dir, 1)).toThrowError(/手动参考图文件缺失/)
    close()
  })

  it('清空覆盖后恢复自动结果', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [PROP, SCENE, CHAR] })
    expect(assets.manifest({ projectPath: dir, segmentNo: 1 }).refs).toHaveLength(3)
    assets.clearRefOverride({ projectPath: dir, segmentNo: 1 })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refOverride).toEqual([])
    expect(manifest.refs.map((item) => item.name)).toEqual(['客厅', '赵建飞'])
    close()
  })

  it('空列表保存 = 恢复自动', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [PROP, SCENE, CHAR] })
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [] })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refOverride).toEqual([])
    expect(manifest.refs.map((item) => item.name)).toEqual(['客厅', '赵建飞'])
    close()
  })

  it('手动列表按模型能力上限截断并 warning', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    db.prepare('INSERT INTO workflow_profile (id, name, provider, workflow_id, capability) VALUES (?, ?, ?, ?, ?)').run(
      'wf-2',
      '两张上限',
      'runninghub',
      'wf',
      JSON.stringify({ maxImages: 2, maxAudioClips: 0, maxAudioSeconds: 15 })
    )
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [SCENE, CHAR, PROP] })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1, profileId: 'wf-2' })
    expect(manifest.capability.maxImages).toBe(2)
    expect(manifest.refs.map((item) => item.path)).toEqual(['资产/scene/客厅.png', '资产/character/赵建飞.png'])
    expect(manifest.warnings.some((warning) => warning.includes('已截断 1 张'))).toBe(true)
    // 场景在截断后仍在列表里，门禁放行
    expect(manifest.blocking).toBeUndefined()
    expect(() => assertSegmentScene(db, dir, 1, undefined, 'wf-2')).not.toThrow()
    close()
  })

  it('手动只补角色/道具时，自动场景仍排第一，门禁照常放行', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [CHAR, PROP] })
    const manifest = assets.manifest({ projectPath: dir, segmentNo: 1 })
    expect(manifest.refs.map((item) => item.path)).toEqual([
      '资产/scene/客厅.png',
      '资产/character/赵建飞.png',
      '资产/prop/搪瓷缸.png'
    ])
    expect(manifest.blocking).toBeUndefined()
    expect(manifest.refs[0]?.name).toBe('客厅')
    expect(() => assertSegmentScene(db, dir, 1)).not.toThrow()
    close()
  })

  it('保存时校验资产与图片：不存在的资产/图直接报错，重复图去重', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    expect(() =>
      assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [ref('asset-gone', 'x', '资产/scene/x.png')] })
    ).toThrowError(/找不到资产/)
    expect(() =>
      assets.setRefOverride({
        projectPath: dir,
        segmentNo: 1,
        refs: [ref('asset-scene', '客厅', '资产/scene/不存在.png')]
      })
    ).toThrowError(/没有这张图/)
    const saved = assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [SCENE, SCENE, CHAR] })
    expect(saved.refs).toHaveLength(2)
    close()
  })

  it('保存阶段图时保留 phaseId', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    seedAsset(db, dir, 'asset-scene-phase', 'scene', '客厅', [{ file: 'S0.png', phaseId: 'S0' }], {
      phases: [{ id: 'S0', name: '常态', order: 0, prompt: '木家具' }]
    })
    const saved = assets.setRefOverride({
      projectPath: dir,
      segmentNo: 1,
      refs: [ref('asset-scene-phase', '客厅', '资产/scene/S0.png', 'S0')]
    })
    expect(saved.refs[0]?.phaseId).toBe('S0')
    // 传了资产里不存在的阶段：回落到图片自己的阶段
    const fallback = assets.setRefOverride({
      projectPath: dir,
      segmentNo: 1,
      refs: [ref('asset-scene-phase', '客厅', '资产/scene/S0.png', 'nope')]
    })
    expect(fallback.refs[0]?.phaseId).toBe('S0')
    // 图片本来就不属于任何阶段：不写 phaseId
    seedAsset(db, dir, 'asset-scene-plain', 'scene', '巷口', [{ file: '巷口.png' }])
    const plain = assets.setRefOverride({
      projectPath: dir,
      segmentNo: 1,
      refs: [ref('asset-scene-plain', '巷口', '资产/scene/巷口.png', 'nope')]
    })
    expect(plain.refs[0]?.phaseId).toBeUndefined()
    close()
  })
})

describe('生成链路使用手动覆盖', () => {
  function wiring(db: DatabaseSync, assets: AssetService) {
    const referencesFor = (pp: string, no: number, profileId?: string, episodeId?: string): string[] =>
      assets
        .manifest({ projectPath: pp, segmentNo: no, ...(profileId ? { profileId } : {}), ...(episodeId ? { episodeId } : {}) })
        .refs.filter((item) => item.exists)
        .map((item) => item.path)
    return {
      referencesFor,
      gen: createGenerationService({ getDb: () => db, referencesFor })
    }
  }

  function requestRefs(db: DatabaseSync, id: string): string[] {
    const row = db.prepare('SELECT request FROM generation WHERE id = ?').get(id) as { request: string }
    return (JSON.parse(row.request) as { references: string[] }).references
  }

  it('单段入队与重跑都按当前覆盖解析参考图', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    const { gen } = wiring(db, assets)
    const first = gen.enqueue({ projectPath: dir, segmentNo: 1, prompt: 'p' })
    expect(requestRefs(db, first.id)).toEqual(['资产/scene/客厅.png', '资产/character/赵建飞.png'])

    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [PROP, SCENE, CHAR] })
    const again = gen.rerun({ projectPath: dir, id: first.id })
    expect(requestRefs(db, again.id)).toEqual([
      '资产/scene/客厅.png',
      '资产/character/赵建飞.png',
      '资产/prop/搪瓷缸.png'
    ])

    assets.clearRefOverride({ projectPath: dir, segmentNo: 1 })
    const restored = gen.rerun({ projectPath: dir, id: again.id })
    expect(requestRefs(db, restored.id)).toEqual(['资产/scene/客厅.png', '资产/character/赵建飞.png'])
    close()
  })

  it('单段入队保留自动场景，手动补充不会挤掉场景图', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    const { gen } = wiring(db, assets)
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [CHAR] })
    const task = gen.enqueue({ projectPath: dir, segmentNo: 1, prompt: 'p' })
    expect(requestRefs(db, task.id)).toEqual(['资产/scene/客厅.png', '资产/character/赵建飞.png'])
    close()
  })

  it('批次入队使用覆盖结果', () => {
    const { db, dir, assets, close } = setup()
    seedAuto(db, dir)
    const { referencesFor, gen } = wiring(db, assets)
    const batch = createBatchService({ getDb: () => db, generation: gen, references: referencesFor })
    assets.setRefOverride({ projectPath: dir, segmentNo: 1, refs: [PROP, CHAR] })
    const created = batch.create({ projectPath: dir, segmentFrom: 1, segmentTo: 1 })
    expect(created.taskIds).toHaveLength(1)
    expect(requestRefs(db, created.taskIds[0]!)).toEqual([
      '资产/scene/客厅.png',
      '资产/character/赵建飞.png',
      '资产/prop/搪瓷缸.png'
    ])
    close()
  })
})
