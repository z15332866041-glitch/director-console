import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import type { GenerationService } from './generationService'
import { assertSegmentScene } from './assetService'
import { resolveEpisode } from './episodeService'
import { segmentShotPlan } from './segmentShots'

export interface BatchInfo {
  id: string
  state: string
  from: number
  to: number
  /** 批次所属集；旧批次（多集之前）为 null，按全项目范围展示 */
  episodeId: string | null
  taskIds: string[]
  progress: { total: number; queued: number; running: number; done: number; failed: number; cancelled: number }
}

interface BatchRange {
  from: number
  to: number
  profileId?: string
  episodeId?: string
  taskIds: string[]
}

export interface BatchService {
  create(input: {
    projectPath: string
    segmentFrom: number
    segmentTo: number
    profileId?: string
    /** 不传 = 默认集（第 1 集）；批量只在集内取段，避免跨集串段 */
    episodeId?: string
  }): BatchInfo
  list(input: { projectPath: string }): BatchInfo[]
  pause(input: { projectPath: string; id: string }): BatchInfo
  resume(input: { projectPath: string; id: string }): BatchInfo
  reconcile(input: { projectPath: string }): { finished: number }
}

export function createBatchService(deps: {
  getDb: (path: string) => DatabaseSync | null
  generation: GenerationService
  audioRefs?: (projectPath: string, segmentNo: number, profileId?: string, episodeId?: string) => string[]
  references?: (projectPath: string, segmentNo: number, profileId?: string, episodeId?: string) => string[]
}): BatchService {
  function parse(row: Record<string, unknown>): BatchInfo {
    const range = row['range'] ? (JSON.parse(String(row['range'])) as BatchRange) : { from: 0, to: 0, taskIds: [] }
    return {
      id: String(row['id']),
      state: String(row['state']),
      from: range.from,
      to: range.to,
      episodeId: range.episodeId ?? null,
      taskIds: range.taskIds ?? [],
      progress: { total: 0, queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 }
    }
  }

  function withProgress(db: DatabaseSync, info: BatchInfo): BatchInfo {
    const progress = { total: info.taskIds.length, queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 }
    for (const id of info.taskIds) {
      const row = db.prepare('SELECT state FROM generation WHERE id = ?').get(id) as { state: string } | undefined
      if (!row) continue
      if (row.state in progress) progress[row.state as keyof typeof progress]++
    }
    return { ...info, progress }
  }

  return {
    create({ projectPath, segmentFrom, segmentTo, profileId, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!project) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
      if (segmentTo < segmentFrom) throw appError('validate', 'VALIDATION', '结束段不能小于起始段')
      const episode = resolveEpisode(db, episodeId)
      if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')

      // 段号只在集内唯一：先定集再取段，跨集同号段不会被重复入队
      // OR episode_id IS NULL 只兼容 v11 之前手工插入的旧行（迁移已回填），避免旧项目批次失效
      const segs = db
        .prepare(
          'SELECT id, no FROM segment WHERE (episode_id = ? OR episode_id IS NULL) AND no BETWEEN ? AND ? ORDER BY no'
        )
        .all(episode.id, segmentFrom, segmentTo) as {
        id: string
        no: number
      }[]
      if (segs.length === 0) throw appError('validate', 'VALIDATION', '该范围没有分段')

      // 分镜图剥离：整段镜头都被剥离的段不能整段生成，批量里正常跳过；
      // 只跳过、不报错，避免一个镜头把整批卡死。
      const active = segs.filter((seg) => {
        const plan = segmentShotPlan(db, seg.id, project.id)
        return !(plan.total > 0 && plan.remaining === 0)
      })
      if (active.length === 0) {
        throw appError(
          'validate',
          'VALIDATION',
          '所选段的镜头都已改为分镜图单独生成，请用「生成分镜镜头」'
        )
      }

      // 先整批校验提示词与场景图，避免中途失败留下半批 queued 任务
      const prompts = new Map<number, string>()
      for (const seg of active) {
        const rev = db
          .prepare('SELECT text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
          .get(seg.id) as { text: string } | undefined
        if (!rev?.text) throw appError('validate', 'VALIDATION', `第 ${seg.no} 段没有提示词，先渲染`)
        assertSegmentScene(db, projectPath, seg.no, episode.id, profileId)
        prompts.set(seg.no, rev.text)
      }

      const taskIds: string[] = []
      for (const seg of active) {
        const audio = deps.audioRefs?.(projectPath, seg.no, profileId, episode.id) ?? []
        const refs = deps.references?.(projectPath, seg.no, profileId, episode.id) ?? []
        const task = deps.generation.enqueue({
          projectPath,
          episodeId: episode.id,
          segmentNo: seg.no,
          prompt: prompts.get(seg.no) ?? '',
          ...(profileId ? { profileId } : {}),
          ...(audio.length ? { audioRefs: audio } : {}),
          ...(refs.length ? { references: refs } : {})
        })
        taskIds.push(task.id)
      }

      const id = randomUUID()
      const range: BatchRange = {
        from: segmentFrom,
        to: segmentTo,
        episodeId: episode.id,
        ...(profileId ? { profileId } : {}),
        taskIds
      }
      db.prepare(
        "INSERT INTO batch (id, project_id, range, state, estimated_cost, started_at) VALUES (?, ?, ?, 'queued', NULL, ?)"
      ).run(id, project.id, JSON.stringify(range), new Date().toISOString())
      return withProgress(db, {
        id,
        state: 'queued',
        from: segmentFrom,
        to: segmentTo,
        episodeId: episode.id,
        taskIds,
        progress: { total: 0, queued: 0, running: 0, done: 0, failed: 0, cancelled: 0 }
      })
    },

    list({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const rows = db.prepare('SELECT * FROM batch ORDER BY rowid DESC').all() as Record<string, unknown>[]
      return rows.map((r) => withProgress(db, parse(r)))
    },

    pause({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM batch WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到批次')
      const info = parse(row)
      for (const taskId of info.taskIds) {
        db.prepare("UPDATE generation SET state = 'cancelled' WHERE id = ? AND state = 'queued'").run(taskId)
      }
      db.prepare("UPDATE batch SET state = 'paused' WHERE id = ?").run(id)
      return withProgress(db, { ...info, state: 'paused' })
    },

    reconcile({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      let finished = 0
      const rows = db.prepare("SELECT * FROM batch WHERE state = 'queued'").all() as Record<string, unknown>[]
      for (const row of rows) {
        const info = parse(row)
        if (info.taskIds.length === 0) continue
        const active = db
          .prepare(
            `SELECT COUNT(*) AS c FROM generation WHERE id IN (${info.taskIds.map(() => '?').join(',')}) AND state IN ('queued','running')`
          )
          .get(...info.taskIds) as { c: number }
        if (active.c === 0) {
          db.prepare("UPDATE batch SET state = 'finished', ended_at = ? WHERE id = ?").run(
            new Date().toISOString(),
            info.id
          )
          finished++
        }
      }
      return { finished }
    },

    resume({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM batch WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到批次')
      const info = parse(row)
      for (const taskId of info.taskIds) {
        db.prepare("UPDATE generation SET state = 'queued' WHERE id = ? AND state = 'cancelled'").run(taskId)
      }
      db.prepare("UPDATE batch SET state = 'queued' WHERE id = ?").run(id)
      return withProgress(db, { ...info, state: 'queued' })
    }
  }
}
