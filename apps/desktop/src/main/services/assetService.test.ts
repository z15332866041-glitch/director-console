import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { assertSegmentScene, createAssetService } from './assetService'

type Projects = ReturnType<typeof createProjectService>

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-asset-'))
  const dir = join(root, 'proj')
  mkdirSync(dir, { recursive: true })
  // 直接建库可跳过项目服务的一次性初始化，让 manifest 用例在 check 里更快
  const raw = openDatabase(join(dir, DB_DIR, DB_FILE))
  raw
    .prepare('INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('p-1', '剧', dir, '16:9', 24, new Date().toISOString())
  raw.close()
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.open({ path: dir })
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    `INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
     VALUES (?, ?, 1, 15, 362, 15.08, 0.5, 0.5, 14.08, NULL, '[]', 'pending', 0)`
  ).run('seg-1', pid)
  db.prepare('INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker) VALUES (?, ?, 1, 5, ?, NULL)').run(
    'shot-1',
    'seg-1',
    '小明起身'
  )
  const structured = {
    raw: '第1场 客厅\n小明：走。',
    scenes: [{ index: 1, title: '客厅', text: '小明：走。' }],
    stats: { chars: 6, scenes: 1 },
    extraction: {
      docType: 'prose',
      characters: [{ name: '小明', aliases: [] }],
      scenes: [{ name: '客厅' }],
      dialogue: [],
      suggestions: []
    }
  }
  db.prepare('INSERT INTO script_doc (id, project_id, src_path, kind, structured) VALUES (?, ?, ?, ?, ?)').run(
    'doc-1',
    pid,
    '剧本/导入/a.txt',
    'prose',
    JSON.stringify(structured)
  )
  const assets = createAssetService({ getDb: (p) => projects.getDb(p) })
  return { root, projects, project, assets }
}

function dbOf(projects: Projects, project: { path: string }) {
  const db = projects.getDb(project.path)
  if (!db) throw new Error('数据库未打开')
  return db
}

function segmentId(projects: Projects, project: { path: string }, no = 1): string {
  const row = dbOf(projects, project).prepare('SELECT id FROM segment WHERE no = ?').get(no) as
    | { id: string }
    | undefined
  if (!row) throw new Error(`找不到第 ${no} 段`)
  return row.id
}

function addShot(
  projects: Projects,
  project: { path: string },
  speaker: string | null,
  no: number,
  segmentNo = 1
): void {
  dbOf(projects, project)
    .prepare('INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker) VALUES (?, ?, ?, ?, ?, ?)')
    .run(`auto-shot-${segmentNo}-${no}`, segmentId(projects, project, segmentNo), no, 3, '自动测试镜头', speaker)
}

function setScene(projects: Projects, project: { path: string }, scene: string, segmentNo = 1): void {
  dbOf(projects, project).prepare('UPDATE segment SET scene = ? WHERE no = ?').run(scene, segmentNo)
}

function setPrompt(projects: Projects, project: { path: string }, text: string, segmentNo = 1): void {
  const db = dbOf(projects, project)
  const seg = segmentId(projects, project, segmentNo)
  const max = db.prepare('SELECT MAX(rev) AS r FROM prompt_rev WHERE segment_id = ?').get(seg) as { r: number | null }
  const rev = (max.r ?? 0) + 1
  db.prepare(
    "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES (?, ?, ?, ?, 'dc', 'minimax-h3', '1', 'manual')"
  ).run(`auto-prompt-${segmentNo}-${rev}`, seg, rev, text)
}

/** 直接写库 + 写项目内的图，跳过 upsert 的落盘流程，让 manifest 用例保持毫秒级。 */
function seedAsset(
  projects: Projects,
  project: { path: string },
  kind: 'character' | 'scene' | 'prop',
  name: string,
  files: string[] = [name]
): { id: string; images: string[] } {
  const dir = join(project.path, '资产', kind)
  mkdirSync(dir, { recursive: true })
  const images = files.map((file, i) => {
    const rel = `资产/${kind}/${name}-${i}.png`
    writeFileSync(join(project.path, rel), Buffer.from(file))
    return { path: rel, sha256: '0'.repeat(64), bytes: Buffer.byteLength(file) }
  })
  const id = `asset-${kind}-${name}`
  dbOf(projects, project)
    .prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, (SELECT id FROM project LIMIT 1), ?, ?, ?, ?, ?, ?)'
    )
    .run(id, kind, name, '[]', JSON.stringify(images), '{}', images.length ? 'ready' : 'missing')
  return { id, images: images.map((x) => x.path) }
}

describe('assetService', () => {
  it('upserts an asset with image and sha', async () => {
    const { root, projects, project, assets } = await setup()
    const img = join(root, 'xiao.png')
    writeFileSync(img, Buffer.from([1, 2, 3, 4]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
    expect(a.status).toBe('ready')
    expect(a.images[0]?.sha256).toHaveLength(64)
    expect(assets.list({ projectPath: project.path })).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('auto-resolves character, scene and prop references with source labels', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'character', '赵建飞')
    seedAsset(projects, project, 'scene', '便利店门口')
    seedAsset(projects, project, 'prop', '牛皮纸袋')
    setScene(projects, project, '便利店门口')
    addShot(projects, project, '赵建飞', 2)
    setPrompt(projects, project, '赵建飞拿起牛皮纸袋，走出便利店门口。')

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.source)).toEqual(['场景:便利店门口', '角色:赵建飞', '道具:牛皮纸袋'])
    expect(m.refs.map((r) => r.name)).toEqual(['便利店门口', '赵建飞', '牛皮纸袋'])
    expect(m.refs.map((r) => r.manual)).toEqual([false, false, false])
    expect(m.refs.every((r) => r.exists)).toBe(true)
    expect(m.warnings).toEqual([])
    projects.close({ path: project.path })
  })

  it('includes characters mentioned in shot text even when cast and speaker are empty', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'character', '赵建飞')
    seedAsset(projects, project, 'scene', '便利店门口')
    setScene(projects, project, '便利店门口')
    dbOf(projects, project)
      .prepare('INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker) VALUES (?, ?, 2, 3, ?, NULL)')
      .run('mention-shot-2', segmentId(projects, project), '赵建飞撑着旧伞走到卷帘门前')
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.some((r) => r.name === '赵建飞')).toBe(true)
    projects.close({ path: project.path })
  })

  it('keeps manual cast first and dedupes it against auto references', async () => {
    const { projects, project, assets } = await setup()
    const xiao = seedAsset(projects, project, 'character', '小明')
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [xiao.id] })
    addShot(projects, project, '小明', 2)
    seedAsset(projects, project, 'scene', '客厅')
    setScene(projects, project, '客厅')
    seedAsset(projects, project, 'prop', '手机')
    setPrompt(projects, project, '小明拿起手机。')

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.source)).toEqual(['场景:客厅', '手动', '道具:手机'])
    expect(m.refs.find((r) => r.manual)?.name).toBe('小明')
    // 手动图和自动图是同一张时只保留手动那条
    expect(m.refs.filter((r) => r.path === xiao.images[0])).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('uses the latest character portrait when the same character has multiple images', async () => {
    const { projects, project, assets } = await setup()
    const second = seedAsset(projects, project, 'character', '小明', ['xiao-1', 'xiao-2'])
    addShot(projects, project, '小明', 2)

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toHaveLength(1)
    expect(m.refs[0]?.path).toBe(second.images[second.images.length - 1])
    expect(m.refs[0]?.path).not.toBe(second.images[0])
    projects.close({ path: project.path })
  })

  it('matches scene assets by containment when names are not identical', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'scene', '便利店门口-白天')
    setScene(projects, project, '便利店门口')

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toHaveLength(1)
    expect(m.refs[0]?.name).toBe('便利店门口-白天')
    expect(m.refs[0]?.source).toBe('场景:便利店门口')
    projects.close({ path: project.path })
  })

  it('adds a prop only when its name appears in the prompt text', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'prop', '牛皮纸袋')

    const empty = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(empty.refs).toEqual([])
    expect(empty.warnings.join()).toContain('本段还没有可用参考图')

    setPrompt(projects, project, '把纸袋放在桌上。')
    expect(assets.manifest({ projectPath: project.path, segmentNo: 1 }).refs).toEqual([])

    setPrompt(projects, project, '把牛皮纸袋递过去。')
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.source)).toEqual(['道具:牛皮纸袋'])
    projects.close({ path: project.path })
  })

  it('skips narration and unknown speakers', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'character', '旁白')
    seedAsset(projects, project, 'character', '未知')
    addShot(projects, project, '旁白', 2)
    addShot(projects, project, '未知', 3)
    addShot(projects, project, null, 4)

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toEqual([])
    projects.close({ path: project.path })
  })

  it('puts lead characters before supporting characters', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'character', '张敏')
    seedAsset(projects, project, 'character', '赵建飞')
    const db = dbOf(projects, project)
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    db.prepare('INSERT INTO character (id, project_id, name, aliases, importance) VALUES (?, ?, ?, ?, ?)').run(
      'c-zhang',
      pid,
      '张敏',
      JSON.stringify([]),
      'support'
    )
    db.prepare('INSERT INTO character (id, project_id, name, aliases, importance) VALUES (?, ?, ?, ?, ?)').run(
      'c-zhao',
      pid,
      '赵建飞',
      JSON.stringify([]),
      'lead'
    )
    addShot(projects, project, '张敏', 2)
    addShot(projects, project, '赵建飞', 3)

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.name)).toEqual(['赵建飞', '张敏'])
    projects.close({ path: project.path })
  })

  it('caps the merged reference list at nine images', async () => {
    const { projects, project, assets } = await setup()
    for (let i = 1; i <= 12; i++) {
      const name = `角色${i}`
      seedAsset(projects, project, 'character', name)
      addShot(projects, project, name, i + 1)
    }

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toHaveLength(9)
    expect(m.refs.map((r) => r.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(m.warnings.join()).toContain('超过 9 张上限')
    projects.close({ path: project.path })
  })

  it('binds assets to a segment and clears gaps', async () => {
    const { root, projects, project, assets } = await setup()
    const img = join(root, 'xiao.png')
    writeFileSync(img, Buffer.from([9, 9, 9]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
    // 先把镜头里的「小明」去掉，确保未绑定时还没有自动角色参考
    dbOf(projects, project).prepare("UPDATE shot SET visual = '空镜' WHERE segment_id = ?").run(segmentId(projects, project))
    expect(assets.gap({ projectPath: project.path })[0]?.reason).toContain('还没有可用参考图')
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [a.id] })
    expect(assets.gap({ projectPath: project.path })).toEqual([])
    projects.close({ path: project.path })
  })

  it('builds an ordered reference manifest', async () => {
    const { root, projects, project, assets } = await setup()
    const img1 = join(root, 'a.png')
    const img2 = join(root, 'b.png')
    writeFileSync(img1, Buffer.from([1]))
    writeFileSync(img2, Buffer.from([2]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img1 })
    const b = assets.upsert({ projectPath: project.path, kind: 'scene', name: '客厅', filePath: img2 })
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [b.id, a.id] })
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.name)).toEqual(['客厅', '小明'])
    expect(m.refs.every((r) => r.exists)).toBe(true)
    expect(m.warnings).toEqual([])
    projects.close({ path: project.path })
  })

  it('flags missing asset images and gaps in consistency', async () => {
    const { root, projects, project, assets } = await setup()
    const img = join(root, 'a.png')
    writeFileSync(img, Buffer.from([1]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [a.id] })
    const c = assets.consistency({ projectPath: project.path })
    expect(c.issues.some((i) => i.message.includes('客厅'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('rejects unknown asset binding', async () => {
    const { projects, project, assets } = await setup()
    expect(() => assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: ['nope'] })).toThrowError(/找不到资产/)
    projects.close({ path: project.path })
  })

  it('缺场景图时 manifest 返回 MISSING_SCENE，生成门禁抛错', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'character', '小明')
    addShot(projects, project, '小明', 2)
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.blocking?.code).toBe('MISSING_SCENE')
    expect(m.blocking?.message).toContain('缺场景图')
    const db = dbOf(projects, project)
    expect(() => assertSegmentScene(db, project.path, 1)).toThrowError(/缺场景图/)
    projects.close({ path: project.path })
  })

  it('「待确认场景」按缺场景拒绝，并提示去确认场景', async () => {
    const { projects, project, assets } = await setup()
    setScene(projects, project, '待确认场景')
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.blocking?.code).toBe('MISSING_SCENE')
    expect(m.blocking?.message).toContain('剧本/分镜页确认场景')
    projects.close({ path: project.path })
  })

  it('手动 cast 里的场景资产也算场景', async () => {
    const { projects, project, assets } = await setup()
    const scene = seedAsset(projects, project, 'scene', '客厅')
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [scene.id] })
    setScene(projects, project, '完全不同的名字')
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.blocking).toBeUndefined()
    expect(m.refs[0]).toMatchObject({ name: '客厅', source: '手动', manual: true })
    projects.close({ path: project.path })
  })

  it('参考图满位时道具直接丢弃并记 warning，不阻塞生成', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'scene', '客厅')
    setScene(projects, project, '客厅')
    for (let i = 1; i <= 8; i++) {
      seedAsset(projects, project, 'character', `角色${i}`)
      addShot(projects, project, `角色${i}`, i + 1)
    }
    seedAsset(projects, project, 'prop', '牛皮纸袋')
    setPrompt(projects, project, '角色1拿起牛皮纸袋。')
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toHaveLength(9)
    expect(m.refs.some((r) => r.source.startsWith('道具:'))).toBe(false)
    expect(m.warnings.join()).toContain('道具「牛皮纸袋」因参考图已满 9 张被丢弃')
    expect(m.blocking).toBeUndefined()
    projects.close({ path: project.path })
  })

  it('重要度排序：场景 → 人物（主角优先）→ 道具；道具永远排最后', async () => {
    const { projects, project, assets } = await setup()
    const db = dbOf(projects, project)
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const addChar = (name: string, importance: string): void => {
      db.prepare('INSERT INTO character (id, project_id, name, aliases, importance) VALUES (?, ?, ?, ?, ?)').run(
        `c-${name}`,
        pid,
        name,
        '[]',
        importance
      )
    }
    seedAsset(projects, project, 'scene', '客厅')
    setScene(projects, project, '客厅')
    seedAsset(projects, project, 'prop', '手电')
    seedAsset(projects, project, 'prop', '牛皮纸袋')
    seedAsset(projects, project, 'character', '保安')
    seedAsset(projects, project, 'character', '赵建飞')
    addChar('保安', 'npc')
    addChar('赵建飞', 'lead')
    addShot(projects, project, '保安', 2)
    addShot(projects, project, '赵建飞', 3)
    // 提示词里道具出现得更早，但排序不能因此压过人物
    setPrompt(projects, project, '手电和牛皮纸袋在桌上，赵建飞与保安对视。')

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    const kinds = m.refs.map((r) => (r.source ?? '').split(':')[0]!.replace('手动', 'manual'))
    expect(kinds[0]).toBe('场景')
    expect(m.refs[0]!.name).toBe('客厅')
    // 主角排在 npc 之前
    const charNames = m.refs.filter((r) => (r.source ?? '').startsWith('角色:')).map((r) => r.name)
    expect(charNames[0]).toBe('赵建飞')
    // 所有道具都排在所有人物之后
    const firstPropIdx = kinds.findIndex((k) => k === '道具')
    const lastCharIdx = kinds.map((k, i) => (k === '角色' ? i : -1)).reduce((a, b) => Math.max(a, b), -1)
    expect(firstPropIdx).toBeGreaterThan(lastCharIdx)
    projects.close({ path: project.path })
  })

  it('Seedance 2.5 档案允许 30 张参考图', async () => {
    const { projects, project, assets } = await setup()
    const db = dbOf(projects, project)
    db.prepare(
      "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping, capability) VALUES ('wf-25', 'Seedance 2.5', 'runninghub', 'w', 'derive', '[]', NULL)"
    ).run()
    seedAsset(projects, project, 'scene', '客厅')
    setScene(projects, project, '客厅')
    for (let i = 1; i <= 12; i++) {
      seedAsset(projects, project, 'character', `角色${i}`)
      addShot(projects, project, `角色${i}`, i + 1)
    }
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1, profileId: 'wf-25' })
    expect(m.capability.maxImages).toBe(30)
    expect(m.refs).toHaveLength(13)
    projects.close({ path: project.path })
  })

  it('Wan3.0 档案按 10 张截断', async () => {
    const { projects, project, assets } = await setup()
    const db = dbOf(projects, project)
    db.prepare(
      "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping, capability) VALUES ('wf-wan', 'Wan3.0', 'runninghub', 'w', 'derive', '[]', NULL)"
    ).run()
    seedAsset(projects, project, 'scene', '客厅')
    setScene(projects, project, '客厅')
    for (let i = 1; i <= 15; i++) {
      seedAsset(projects, project, 'character', `角色${i}`)
      addShot(projects, project, `角色${i}`, i + 1)
    }
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1, profileId: 'wf-wan' })
    expect(m.capability.maxImages).toBe(10)
    expect(m.refs).toHaveLength(10)
    expect(m.warnings.join()).toContain('超过 10 张上限')
    projects.close({ path: project.path })
  })

  it('角色称呼（兰姐 ↔ 张菊兰）唯一命中时自动关联参考图，多人同字不误关联', async () => {
    const { projects, project, assets } = await setup()
    seedAsset(projects, project, 'scene', '山西瑞康门店外')
    setScene(projects, project, '山西瑞康门店外')
    seedAsset(projects, project, 'character', '张菊兰')
    addShot(projects, project, '兰姐', 2)
    const m1 = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m1.refs.map((r) => r.name)).toContain('张菊兰')
    expect(m1.refs.find((r) => r.name === '张菊兰')?.manual).toBe(false)

    // 再加一个同样含「兰」的角色：不唯一时绝不误关联
    seedAsset(projects, project, 'character', '李美兰')
    const m2 = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m2.refs.some((r) => r.name === '张菊兰' || r.name === '李美兰')).toBe(false)
    projects.close({ path: project.path })
  })

  it('H3 档案按工作流最大槽位（9 张）保留全部实际参考图，不人为截断到 4 张（由执行层动态开接口）', async () => {
    const { projects, project, assets } = await setup()
    const db = dbOf(projects, project)
    db.prepare(
      "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping, capability) VALUES ('wf-h3', 'H3', 'runninghub', 'w', 'derive', '[]', ?)"
    ).run(JSON.stringify({ maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 15 }))
    seedAsset(projects, project, 'scene', '出租屋')
    setScene(projects, project, '出租屋')
    seedAsset(projects, project, 'character', '林晚')
    seedAsset(projects, project, 'character', '前台姑娘')
    seedAsset(projects, project, 'prop', '银行卡')
    seedAsset(projects, project, 'prop', '存折')
    seedAsset(projects, project, 'prop', '计算器')
    addShot(projects, project, '林晚', 2)
    addShot(projects, project, '前台姑娘', 3)
    db.prepare("UPDATE shot SET visual = '林晚拿着银行卡、存折和计算器与前台姑娘交谈'").run()

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1, profileId: 'wf-h3' })
    expect(m.refs).toHaveLength(6)
    projects.close({ path: project.path })
  })
})
