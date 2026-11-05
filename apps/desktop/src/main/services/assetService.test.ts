import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { initRepo } from './workspaceService'
import { createAssetService } from './assetService'

type Projects = ReturnType<typeof createProjectService>

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-asset-'))
  const dir = join(root, 'proj')
  mkdirSync(dir, { recursive: true })
  // 直接建库可跳过一次性的 Git 初始化，让 manifest 用例在 check 里更快
  const raw = openDatabase(join(dir, DB_DIR, DB_FILE))
  raw
    .prepare('INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('p-1', '剧', dir, '16:9', 24, new Date().toISOString())
  raw.close()
  initRepo(dir)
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

function image(root: string, name: string): string {
  const file = join(root, `${name}.png`)
  writeFileSync(file, Buffer.from(name))
  return file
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
    const { root, projects, project, assets } = await setup()
    assets.upsert({ projectPath: project.path, kind: 'character', name: '赵建飞', filePath: image(root, 'zhao') })
    assets.upsert({ projectPath: project.path, kind: 'scene', name: '便利店门口', filePath: image(root, 'store') })
    assets.upsert({ projectPath: project.path, kind: 'prop', name: '牛皮纸袋', filePath: image(root, 'bag') })
    setScene(projects, project, '便利店门口')
    addShot(projects, project, '赵建飞', 2)
    setPrompt(projects, project, '赵建飞拿起牛皮纸袋，走出便利店门口。')

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.source)).toEqual(['角色:赵建飞', '场景:便利店门口', '道具:牛皮纸袋'])
    expect(m.refs.map((r) => r.name)).toEqual(['赵建飞', '便利店门口', '牛皮纸袋'])
    expect(m.refs.map((r) => r.manual)).toEqual([false, false, false])
    expect(m.refs.every((r) => r.exists)).toBe(true)
    expect(m.warnings).toEqual([])
    projects.close({ path: project.path })
  })

  it('keeps manual cast first and dedupes it against auto references', async () => {
    const { root, projects, project, assets } = await setup()
    const xiao = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: image(root, 'xiao') })
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [xiao.id] })
    addShot(projects, project, '小明', 2)
    assets.upsert({ projectPath: project.path, kind: 'scene', name: '客厅', filePath: image(root, 'living') })
    setScene(projects, project, '客厅')
    assets.upsert({ projectPath: project.path, kind: 'prop', name: '手机', filePath: image(root, 'phone') })
    setPrompt(projects, project, '小明拿起手机。')

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.source)).toEqual(['手动', '场景:客厅', '道具:手机'])
    expect(m.refs[0]?.manual).toBe(true)
    // 手动图和自动图是同一张时只保留手动那条
    expect(m.refs.filter((r) => r.path === xiao.images[0]?.path)).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('uses the latest character portrait when the same character has multiple images', async () => {
    const { root, projects, project, assets } = await setup()
    assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: image(root, 'xiao-1') })
    const second = assets.upsert({
      projectPath: project.path,
      kind: 'character',
      name: '小明',
      filePath: image(root, 'xiao-2')
    })
    addShot(projects, project, '小明', 2)

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toHaveLength(1)
    expect(m.refs[0]?.path).toBe(second.images[second.images.length - 1]?.path)
    expect(m.refs[0]?.path).not.toBe(second.images[0]?.path)
    projects.close({ path: project.path })
  })

  it('matches scene assets by containment when names are not identical', async () => {
    const { root, projects, project, assets } = await setup()
    assets.upsert({ projectPath: project.path, kind: 'scene', name: '便利店门口-白天', filePath: image(root, 'store-day') })
    setScene(projects, project, '便利店门口')

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toHaveLength(1)
    expect(m.refs[0]?.name).toBe('便利店门口-白天')
    expect(m.refs[0]?.source).toBe('场景:便利店门口')
    projects.close({ path: project.path })
  })

  it('adds a prop only when its name appears in the prompt text', async () => {
    const { root, projects, project, assets } = await setup()
    assets.upsert({ projectPath: project.path, kind: 'prop', name: '牛皮纸袋', filePath: image(root, 'bag') })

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
    const { root, projects, project, assets } = await setup()
    assets.upsert({ projectPath: project.path, kind: 'character', name: '旁白', filePath: image(root, 'narrator') })
    assets.upsert({ projectPath: project.path, kind: 'character', name: '未知', filePath: image(root, 'unknown') })
    addShot(projects, project, '旁白', 2)
    addShot(projects, project, '未知', 3)
    addShot(projects, project, null, 4)

    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs).toEqual([])
    projects.close({ path: project.path })
  })

  it('puts lead characters before supporting characters', async () => {
    const { root, projects, project, assets } = await setup()
    assets.upsert({ projectPath: project.path, kind: 'character', name: '张敏', filePath: image(root, 'zhang') })
    assets.upsert({ projectPath: project.path, kind: 'character', name: '赵建飞', filePath: image(root, 'zhao') })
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
    const { root, projects, project, assets } = await setup()
    for (let i = 1; i <= 12; i++) {
      const name = `角色${i}`
      assets.upsert({ projectPath: project.path, kind: 'character', name, filePath: image(root, `c-${i}`) })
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
})
