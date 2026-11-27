import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createGenerationService } from './generationService'
import { createBatchService } from './batchService'
import { createAssetService } from './assetService'

function setup(prompts = true) {
  const root = mkdtempSync(join(tmpdir(), 'dc-batch-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db0 = projects.getDb(project.path)!
  // 真实项目至少有 1 条工作流档案；没有档案 enqueue 会被前置校验拦下（另有专门用例覆盖）
  db0.prepare(
    "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping) VALUES ('wf-test', 'h3-1pass-9img', 'runninghub', '2117137894283505665', 'derive', '[]')"
  ).run()

  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  for (const no of [1, 2]) {
    db.prepare(
      "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, scene, status, current_version) VALUES (?, ?, ?, 15, 362, 15.08, 14.08, '客厅', 'pending', 0)"
    ).run(`s${no}`, pid, no)
    if (prompts) {
      db.prepare(
        "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES (?, ?, 1, 'p', 'dc', 'minimax-h3', '1', 'template')"
      ).run(`r${no}`, `s${no}`)
    }
  }
  mkdirSync(join(project.path, '资产', 'scene'), { recursive: true })
  writeFileSync(join(project.path, '资产', 'scene', '客厅.png'), Buffer.from('scene'))
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'asset-scene-客厅',
    pid,
    'scene',
    '客厅',
    '[]',
    JSON.stringify([{ path: '资产/scene/客厅.png', sha256: '0'.repeat(64), bytes: 5 }]),
    JSON.stringify({ prompt: '客厅' }),
    'ready'
  )
  const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
  const batch = createBatchService({ getDb: (p) => projects.getDb(p), generation: gen })
  return { root, projects, project, gen, batch }
}

describe('batchService', () => {
  it('creates tasks for a segment range', () => {
    const { projects, project, gen, batch } = setup()
    const b = batch.create({ projectPath: project.path, segmentFrom: 1, segmentTo: 2 })
    expect(b.taskIds).toHaveLength(2)
    expect(b.progress.queued).toBe(2)
    expect(gen.list({ projectPath: project.path })).toHaveLength(2)
    projects.close({ path: project.path })
  })

  it('pauses and resumes', () => {
    const { projects, project, batch } = setup()
    const b = batch.create({ projectPath: project.path, segmentFrom: 1, segmentTo: 2 })
    const paused = batch.pause({ projectPath: project.path, id: b.id })
    expect(paused.state).toBe('paused')
    expect(paused.progress.cancelled).toBe(2)
    const resumed = batch.resume({ projectPath: project.path, id: b.id })
    expect(resumed.progress.queued).toBe(2)
    projects.close({ path: project.path })
  })

  it('reconciles finished batches', () => {
    const { projects, project, batch } = setup()
    const b = batch.create({ projectPath: project.path, segmentFrom: 1, segmentTo: 2 })
    const db = projects.getDb(project.path)!
    for (const id of b.taskIds) db.prepare("UPDATE generation SET state = 'done' WHERE id = ?").run(id)
    const r = batch.reconcile({ projectPath: project.path })
    expect(r.finished).toBe(1)
    expect(batch.list({ projectPath: project.path })[0]?.state).toBe('finished')
    projects.close({ path: project.path })
  })

  it('refuses segments without prompts', () => {
    const { projects, project, batch } = setup(false)
    expect(() => batch.create({ projectPath: project.path, segmentFrom: 1, segmentTo: 2 })).toThrowError(/没有提示词/)
    projects.close({ path: project.path })
  })

  it('refuses to create a batch when a segment has no usable scene image', () => {
    const { projects, project, gen } = setup()
    const db = projects.getDb(project.path)!
    db.prepare("UPDATE asset SET images = '[]' WHERE kind = 'scene'").run()
    const batch = createBatchService({ getDb: (p) => projects.getDb(p), generation: gen })
    expect(() => batch.create({ projectPath: project.path, segmentFrom: 1, segmentTo: 2 })).toThrowError(/缺场景图/)
    expect(gen.list({ projectPath: project.path })).toHaveLength(0)
    projects.close({ path: project.path })
  })

  it('inherits auto-resolved reference images in generation tasks', () => {
    const { root, projects, project, gen } = setup()
    const assets = createAssetService({ getDb: (p) => projects.getDb(p) })
    const zhaoFile = join(root, 'zhao.png')
    const bagFile = join(root, 'bag.png')
    writeFileSync(zhaoFile, Buffer.from('zhao'))
    writeFileSync(bagFile, Buffer.from('bag'))
    const zhao = assets.upsert({ projectPath: project.path, kind: 'character', name: '赵建飞', filePath: zhaoFile })
    const bag = assets.upsert({ projectPath: project.path, kind: 'prop', name: '牛皮纸袋', filePath: bagFile })

    const db = projects.getDb(project.path)!
    db.prepare('INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker) VALUES (?, ?, ?, ?, ?, ?)').run(
      'shot-zhao',
      's1',
      1,
      3,
      '赵建飞起身',
      '赵建飞'
    )
    db.prepare("UPDATE prompt_rev SET text = ? WHERE segment_id = 's1' AND rev = 1").run('赵建飞拿起牛皮纸袋')

    const batch = createBatchService({
      getDb: (p) => projects.getDb(p),
      generation: gen,
      references: (projectPath, segmentNo) =>
        assets
          .manifest({ projectPath, segmentNo })
          .refs.filter((r) => r.exists)
          .map((r) => r.path)
    })
    batch.create({ projectPath: project.path, segmentFrom: 1, segmentTo: 1 })

    const task = gen.list({ projectPath: project.path })[0]
    expect(task?.request?.['references']).toEqual([
      '资产/scene/客厅.png',
      zhao.images.at(-1)?.path,
      bag.images.at(-1)?.path
    ])
    projects.close({ path: project.path })
  })
})
