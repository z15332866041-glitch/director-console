import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createRunningHubExecutor } from './runninghubExecutor'
import { createEpisodeService } from './episodeService'
import { createExportService } from './exportService'
import { createGenerationService } from './generationService'
import { createProjectService } from './projectService'
import { createReportService } from './reportService'
import { createUsageService } from './usageService'
import { createWorkflowService } from './workflowService'

const graph = JSON.stringify({
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
  5: { class_type: 'LoadImage', inputs: { image: 'x.png' } }
})

/** 每集的段数不同 → 用量页切集能看到不同的数据。 */
const SEGMENTS_PER_EPISODE = [2, 1, 3]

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

function addSegment(db: DatabaseSync, id: string, episodeId: string, no: number): void {
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, episode_id, no, requested_sec, frames, actual_sec, content_sec, scene, status, current_version) VALUES (?, ?, ?, ?, 10, 242, 10.08, 9.08, '客厅', 'pending', 0)"
  ).run(id, pid, episodeId, no)
}

/**
 * 「真机」（不付费）验收：真实项目目录 + 真实 SQLite + 真实 RunningHub 执行器落盘逻辑，
 * 只把远端 HTTP 客户端换成假的（不联网、不扣费），每集生成占位视频。
 * 固定目录由 scripts/verify-episode-output-usage.mjs 通过 DC_EPISODE_OUTPUT_E2E_DIR 指定，
 * 便于脚本用 node:sqlite 独立复核文件路径与按集用量。
 */
describe('episode output + usage e2e (real project + real db file)', () => {
  it('3 集各自落盘到 生成/第NN集/段NN，用量按集分开', async () => {
    const base = process.env['DC_EPISODE_OUTPUT_E2E_DIR'] ?? mkdtempSync(join(tmpdir(), 'dc-ep-out-e2e-'))
    rmSync(base, { recursive: true, force: true })
    mkdirSync(base, { recursive: true })

    const projects = createProjectService({ recentFile: join(base, 'recent.json') })
    const project = projects.create({ name: '三集输出验收', path: join(base, 'project') }).project
    const db = projects.getDb(project.path)!
    seedScene(project.path, db)
    const episodes = createEpisodeService({ getDb: (p) => projects.getDb(p) })
    const defaultEpisode = episodes.list({ projectPath: project.path })[0]!
    const created = [defaultEpisode]
    created.push(episodes.create({ projectPath: project.path }))
    created.push(episodes.create({ projectPath: project.path }))
    // 每次创建后重排 no，确保 1/2/3
    episodes.reorder({ projectPath: project.path, ids: created.map((e) => e.id) })
    const ordered = episodes.list({ projectPath: project.path })
    expect(ordered.map((e) => e.no)).toEqual([1, 2, 3])

    ordered.forEach((episode, index) => {
      const count = SEGMENTS_PER_EPISODE[index]!
      for (let no = 1; no <= count; no++) addSegment(db, `s-${episode.no}-${no}`, episode.id, no)
    })

    const wf = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const profile = wf.importProfile({ projectPath: project.path, name: 'wf', workflowId: 'w1', graphJson: graph })
    const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
    const usage = createUsageService({ getDb: (p) => projects.getDb(p) })

    let coins = 100
    /** 假 RunningHub：只返回占位字节，永不联网；每次生成消耗递增积分（模拟真实计费差异）。 */
    const makeExecutor = (): ReturnType<typeof createRunningHubExecutor> =>
      createRunningHubExecutor(project.path, {
        getDb: (p) => projects.getDb(p),
        client: {
          upload: async () => ({ ok: true as const, data: 'api/x.png' }),
          createTask: async () => ({ ok: true as const, data: 't1' }),
          queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
          cancel: async () => ({ ok: true as const, data: undefined }),
          waitFor: async () => {
            coins += 1
            return {
              ok: true as const,
              data: { taskId: 't1', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4', costCoins: coins }
            }
          }
        },
        download: async () => Buffer.from(`placeholder-episode-video-${coins}`),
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

    for (const episode of ordered) {
      for (let no = 1; no <= SEGMENTS_PER_EPISODE[episode.no - 1]!; no++) {
        gen.enqueue({
          projectPath: project.path,
          episodeId: episode.id,
          segmentNo: no,
          prompt: `第${episode.no}集第${no}段提示词`,
          profileId: profile.id,
          references: [],
          audioRefs: []
        })
      }
      const r = await gen.runQueue({ projectPath: project.path, episodeId: episode.id, executor: makeExecutor() })
      expect(r.failed).toBe(0)
    }

    // 文件都在各自集目录，互不覆盖
    const expectedFiles: { episodeNo: number; segmentNo: number; file: string; bytes: number }[] = []
    for (const episode of ordered) {
      for (let no = 1; no <= SEGMENTS_PER_EPISODE[episode.no - 1]!; no++) {
        const file = `生成/第${String(episode.no).padStart(2, '0')}集/段${String(no).padStart(2, '0')}/段${String(no).padStart(2, '0')}-V1.mp4`
        expect(existsSync(join(project.path, file))).toBe(true)
        expectedFiles.push({ episodeNo: episode.no, segmentNo: no, file, bytes: 0 })
      }
    }
    // 旧扁平目录不应被新建
    expect(existsSync(join(project.path, '生成', '段01'))).toBe(false)

    const doneRows = db
      .prepare("SELECT s.episode_id AS episodeId, s.no AS segmentNo, g.file AS file FROM generation g JOIN segment s ON s.id = g.segment_id WHERE g.state = 'done'")
      .all() as { episodeId: string; segmentNo: number; file: string }[]
    expect(doneRows).toHaveLength(6)

    const episodeUsage = ordered.map((episode) => {
      const summary = usage.summary({ projectPath: project.path, episodeId: episode.id })
      const video = summary.totals.find((t) => t.kind === 'video')
      return {
        no: episode.no,
        id: episode.id,
        segments: SEGMENTS_PER_EPISODE[episode.no - 1]!,
        usageCount: video?.count ?? 0,
        usageCost: video?.cost ?? 0,
        files: expectedFiles.filter((f) => f.episodeNo === episode.no).map((f) => f.file)
      }
    })
    expect(episodeUsage.map((u) => u.usageCount)).toEqual([2, 1, 3])
    // 各集合计成本不同 → 用量页切集能看到不同数据
    expect(new Set(episodeUsage.map((u) => u.usageCost)).size).toBe(3)
    const allUsage = usage.summary({ projectPath: project.path })
    expect(allUsage.totals[0]?.count).toBe(6)

    // 报告文件清单 + 导出成片清单都用 DB 里的新路径（按集）
    const report = createReportService({ getDb: (p) => projects.getDb(p) })
    const reportFile = report.generate({ projectPath: project.path, episodeId: ordered[0]!.id })
    const reportMd = readFileSync(reportFile.mdFile, 'utf-8')
    expect(reportMd).toContain('## 成片文件')
    expect(reportMd).toContain('生成/第01集/段01/段01-V1.mp4')
    expect(reportMd).toContain('生成/第01集/段02/段02-V1.mp4')
    expect(reportMd).not.toContain('生成/第02集/段01/段01-V1.mp4')
    expect(reportMd).toContain('## 本集用量')
    // 集报告只算本集用量（第 1 集 2 条）
    expect(reportMd).toContain('| video | 2 |')

    const exportSvc = createExportService({ getDb: (p) => projects.getDb(p) })
    exportSvc.deliverables({ projectPath: project.path })
    const deliverableList = readFileSync(join(project.path, '交付', '成片清单.md'), 'utf-8')
    expect(deliverableList).toContain('生成/第01集/段01/段01-V1.mp4')
    expect(deliverableList).toContain('生成/第03集/段03/段03-V1.mp4')
    expect(deliverableList).toContain('| 集 | 段 | 版本 |')

    const evidence = {
      projectPath: project.path,
      dbPath: join(project.path, '.director', 'app.db'),
      userVersion: (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      episodes: episodeUsage,
      generation: doneRows
    }
    writeFileSync(join(base, 'result.json'), JSON.stringify(evidence, null, 2), 'utf-8')
    projects.close({ path: project.path })
  })
})
