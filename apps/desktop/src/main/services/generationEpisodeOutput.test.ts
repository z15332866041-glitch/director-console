import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createRunningHubExecutor } from './runninghubExecutor'
import { createEpisodeService } from './episodeService'
import { createGenerationService } from './generationService'
import { createProjectService } from './projectService'
import { createUsageService } from './usageService'
import { createWorkflowService } from './workflowService'

const graph = JSON.stringify({
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
  5: { class_type: 'LoadImage', inputs: { image: 'x.png' } }
})

/** 每段都要过场景门禁：给项目补一张真实存在的场景图。 */
function seedScene(projectPath: string, db: DatabaseSync): void {
  mkdirSync(join(projectPath, '资产', 'scene'), { recursive: true })
  writeFileSync(join(projectPath, '资产', 'scene', '客厅.png'), Buffer.from('scene'))
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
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
}

function addSegment(db: DatabaseSync, id: string, episodeId: string | null, no = 1): void {
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    'INSERT INTO segment (id, project_id, episode_id, no, requested_sec, frames, actual_sec, content_sec, scene, status, current_version) VALUES (?, ?, ?, ?, 15, 362, 15.08, 14.08, ?, \'pending\', 0)'
  ).run(id, pid, episodeId, no, '客厅')
}

/** 假 RunningHub：不联网、不花钱，只把下载内容当占位视频写盘。 */
function fakeClient(bytes: Buffer, seen: { files: number }) {
  return {
    upload: async () => ({ ok: true as const, data: 'api/x.png' }),
    createTask: async () => ({ ok: true as const, data: 't1' }),
    queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
    cancel: async () => ({ ok: true as const, data: undefined }),
    waitFor: async () => ({
      ok: true as const,
      data: { taskId: 't1', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4', costCoins: 1 }
    }),
    download: async () => {
      seen.files++
      return bytes
    }
  }
}

function setupThreeEpisodes() {
  const root = mkdtempSync(join(tmpdir(), 'dc-ep-out-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '三集剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  seedScene(project.path, db)
  const episodes = createEpisodeService({ getDb: (p) => projects.getDb(p) })
  const defaults = episodes.list({ projectPath: project.path })
  const ep1 = defaults[0]!
  const ep2 = episodes.create({ projectPath: project.path })
  const ep3 = episodes.create({ projectPath: project.path })
  addSegment(db, 's-ep1', ep1.id)
  addSegment(db, 's-ep2', ep2.id)
  addSegment(db, 's-ep3', ep3.id)
  const wf = createWorkflowService({ getDb: (p) => projects.getDb(p) })
  const profile = wf.importProfile({ projectPath: project.path, name: 'wf', workflowId: 'w1', graphJson: graph })
  const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
  const usage = createUsageService({ getDb: (p) => projects.getDb(p) })
  return { projects, project, db, episodes, ep1, ep2, ep3, profile, gen, usage }
}

describe('按集输出目录（生成/第NN集/段NN）', () => {
  it('3 集各生成一段：文件落在各自集目录，互不覆盖，用量记到各自集', async () => {
    const { projects, project, db, episodes, ep1, ep2, ep3, profile, gen, usage } = setupThreeEpisodes()
    const seen = { files: 0 }
    const client = fakeClient(Buffer.from([1, 2, 3]), seen)
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1, 2, 3]),
      onUsage: (info) => {
        usage.record({
          projectPath: info.projectPath,
          kind: 'video',
          ...(info.episodeId ? { episodeId: info.episodeId } : {}),
          provider: 'runninghub',
          refId: info.taskId,
          ...(typeof info.costCoins === 'number' ? { costAmount: info.costCoins, costUnit: 'coins' } : {})
        })
      }
    })

    for (const episode of episodes.list({ projectPath: project.path })) {
      const task = gen.enqueue({
        projectPath: project.path,
        episodeId: episode.id,
        segmentNo: 1,
        prompt: `第${episode.no}集提示词`,
        profileId: profile.id,
        references: [],
        audioRefs: []
      })
      expect(task.episodeId).toBe(episode.id)
      expect(task.episodeNo).toBe(episode.no)
      const r = await gen.runQueue({ projectPath: project.path, episodeId: episode.id, executor: exec })
      expect(r.failed).toBe(0)
    }

    const done = db
      .prepare("SELECT episode_id, file FROM generation WHERE state = 'done' ORDER BY rowid")
      .all() as { episode_id: string; file: string }[]
    expect(done).toHaveLength(3)
    const expected = [ep1, ep2, ep3].map(
      (ep) => `生成/第${String(ep.no).padStart(2, '0')}集/段01/段01-V1.mp4`
    )
    expect(done.map((r) => r.file)).toEqual(expected)
    // 真实文件写在各自集目录里
    for (const rel of expected) {
      expect(existsSync(join(project.path, rel))).toBe(true)
    }

    // 版本列表按集隔离：每集只看到自己那段
    for (const ep of [ep1, ep2, ep3]) {
      const versions = gen.versions({ projectPath: project.path, episodeId: ep.id, segmentNo: 1 })
      expect(versions).toHaveLength(1)
      expect(versions[0]?.file).toBe(`生成/第${String(ep.no).padStart(2, '0')}集/段01/段01-V1.mp4`)
      expect(versions[0]?.version).toBe(1)
    }

    // 用量台账：3 条视频账，各自归属本集；按集汇总各 1 条且金额不同口径一致
    const video = usage.list({ projectPath: project.path, kind: 'video' })
    expect(video).toHaveLength(3)
    expect(new Set(video.map((e) => e.episodeId))).toEqual(new Set([ep1.id, ep2.id, ep3.id]))
    for (const ep of [ep1, ep2, ep3]) {
      const summary = usage.summary({ projectPath: project.path, episodeId: ep.id })
      expect(summary.totals).toHaveLength(1)
      expect(summary.totals[0]?.kind).toBe('video')
      expect(summary.totals[0]?.cost).toBe(1)
    }
    expect(usage.summary({ projectPath: project.path }).totals[0]?.count).toBe(3)
    expect(seen.files).toBe(0) // download 由测试注入，没走网络
    projects.close({ path: project.path })
  })

  it('重跑写新版本号，落在同一集目录；旧版移进回收站（段目录只留最新一版）', async () => {
    const { projects, project, db, ep1, profile, gen } = setupThreeEpisodes()
    const client = fakeClient(Buffer.from([1]), { files: 0 })
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1])
    })
    const first = gen.enqueue({
      projectPath: project.path,
      episodeId: ep1.id,
      segmentNo: 1,
      prompt: 'p1',
      profileId: profile.id,
      references: [],
      audioRefs: []
    })
    await gen.runQueue({ projectPath: project.path, episodeId: ep1.id, executor: exec })
    gen.rerun({ projectPath: project.path, id: first.id })
    await gen.runQueue({ projectPath: project.path, episodeId: ep1.id, executor: exec })

    const files = db
      .prepare('SELECT version, file FROM generation ORDER BY version')
      .all() as { version: number; file: string }[]
    expect(files.map((f) => f.version)).toEqual([1, 2])
    expect(files[1]?.file).toBe('生成/第01集/段01/段01-V2.mp4')
    // 最新一版留在段目录；旧版移到回收站并同步 DB 路径（不删除）
    expect(files[0]?.file).toBe('回收站/生成/第01集/段01/段01-V1.mp4')
    expect(existsSync(join(project.path, '生成/第01集/段01/段01-V1.mp4'))).toBe(false)
    expect(existsSync(join(project.path, '生成/第01集/段01/段01-V2.mp4'))).toBe(true)
    expect(existsSync(join(project.path, '回收站/生成/第01集/段01/段01-V1.mp4'))).toBe(true)
    // 版本列表仍能看到两版（走 DB 路径，不是扫段目录）
    expect(gen.versions({ projectPath: project.path, episodeId: ep1.id, segmentNo: 1 }).map((v) => v.version)).toEqual([
      1, 2
    ])
    projects.close({ path: project.path })
  })
})

describe('旧路径兜底读取（v13 之前的 生成/段NN）', () => {
  function setupLegacy() {
    const root = mkdtempSync(join(tmpdir(), 'dc-legacy-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const project = projects.create({ name: '旧项目', path: join(root, 'proj') }).project
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const ep1 = (db.prepare('SELECT id, no FROM episode LIMIT 1').get() as { id: string; no: number })
    db.prepare(
      "INSERT INTO segment (id, project_id, episode_id, no, requested_sec, content_sec, status, current_version) VALUES ('s1', ?, ?, 1, 15, 14, 'pending', 0)"
    ).run(pid, ep1.id)
    const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
    return { projects, project, db, gen }
  }

  it('DB 记录的旧相对路径继续可读；新目录与旧目录并存时去重排序', () => {
    const { projects, project, db, gen } = setupLegacy()
    mkdirSync(join(project.path, '生成', '段01'), { recursive: true })
    writeFileSync(join(project.path, '生成', '段01', '段01-V1.mp4'), Buffer.from([1, 2]))
    db.prepare(
      "INSERT INTO generation (id, segment_id, episode_id, version, provider, state, file) VALUES ('g1', 's1', (SELECT id FROM episode LIMIT 1), 1, 'runninghub', 'done', '生成/段01/段01-V1.mp4')"
    ).run()

    // 只有旧文件：按 DB 记录读回
    const legacyOnly = gen.versions({ projectPath: project.path, segmentNo: 1 })
    expect(legacyOnly).toHaveLength(1)
    expect(legacyOnly[0]).toEqual({ file: '生成/段01/段01-V1.mp4', version: 1, bytes: 2 })

    // 新目录多一版（模拟升级后新生成）：新旧都在，按版本排序且不重复
    mkdirSync(join(project.path, '生成', '第01集', '段01'), { recursive: true })
    writeFileSync(join(project.path, '生成', '第01集', '段01', '段01-V2.mp4'), Buffer.from([1, 2, 3]))
    const both = gen.versions({ projectPath: project.path, segmentNo: 1 })
    expect(both.map((v) => [v.version, v.file])).toEqual([
      [1, '生成/段01/段01-V1.mp4'],
      [2, '生成/第01集/段01/段01-V2.mp4']
    ])
    expect(both[1]?.bytes).toBe(3)
    projects.close({ path: project.path })
  })

  it('DB 记录的自定义相对路径优先，文件不存在时跳过', () => {
    const { projects, project, db, gen } = setupLegacy()
    mkdirSync(join(project.path, '生成', '手工'), { recursive: true })
    writeFileSync(join(project.path, '生成', '手工', '段01-V5.mp4'), Buffer.from([9]))
    db.prepare(
      "INSERT INTO generation (id, segment_id, episode_id, version, provider, state, file) VALUES ('g1', 's1', (SELECT id FROM episode LIMIT 1), 5, 'runninghub', 'done', '生成/手工/段01-V5.mp4')"
    ).run()
    db.prepare(
      "INSERT INTO generation (id, segment_id, episode_id, version, provider, state, file) VALUES ('g2', 's1', (SELECT id FROM episode LIMIT 1), 6, 'runninghub', 'done', '生成/不存在/段01-V6.mp4')"
    ).run()
    const versions = gen.versions({ projectPath: project.path, segmentNo: 1 })
    expect(versions.map((v) => v.version)).toEqual([5])
    expect(versions[0]?.file).toBe('生成/手工/段01-V5.mp4')
    projects.close({ path: project.path })
  })

  it('旧扁平目录只归默认集：别的集读不到（避免串集）', () => {
    const { projects, project, db, gen } = setupLegacy()
    mkdirSync(join(project.path, '生成', '段01'), { recursive: true })
    writeFileSync(join(project.path, '生成', '段01', '段01-V1.mp4'), Buffer.from([1]))
    const episodes = createEpisodeService({ getDb: (p) => projects.getDb(p) })
    const ep2 = episodes.create({ projectPath: project.path })
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    db.prepare(
      "INSERT INTO segment (id, project_id, episode_id, no, requested_sec, content_sec, status, current_version) VALUES ('s2', ?, ?, 1, 15, 14, 'pending', 0)"
    ).run(pid, ep2.id)
    // 第 2 集没有自己的文件，不能读到默认集的旧文件
    expect(gen.versions({ projectPath: project.path, episodeId: ep2.id, segmentNo: 1 })).toEqual([])
    // 默认集仍可读
    expect(gen.versions({ projectPath: project.path, segmentNo: 1 })).toHaveLength(1)
    projects.close({ path: project.path })
  })
})
