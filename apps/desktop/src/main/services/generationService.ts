import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { assertSegmentScene } from './assetService'
import { isDefaultEpisode, resolveEpisode, resolveSegmentRef } from './episodeService'
import {
  generationSegmentDir,
  legacySegmentDir,
  videoVersionFromName
} from './generationPaths'

export interface GenerationTask {
  id: string
  segmentNo: number
  /** 任务归属的集；旧行/手工插入的行可能为空，写入时按默认集兜底 */
  episodeId: string | null
  /** 集号（落盘目录 第NN集 用）；取不到时空，执行器按默认集兜底 */
  episodeNo: number | null
  version: number
  state: string
  provider: string
  profileId: string | null
  file: string | null
  errorCode: string | null
  errorMessage?: string | null
  elapsedMs?: number | null
  request: Record<string, unknown> | null
}

export interface GenerationCost {
  amount: number
  unit: 'credit' | 'usd' | 'cny'
  raw?: string
}

export type GenerationExecutor = (task: {
  id: string
  segmentNo: number
  /** 归属集：落盘路径与用量记账都用它 */
  episodeId: string | null
  episodeNo: number | null
  version: number
  prompt: string
  references: string[]
  audioRefs?: string[]
}) => Promise<
  | { ok: true; file: string; cost?: GenerationCost; elapsedMs?: number }
  | { ok: false; code: string; message: string; retryable?: boolean; cancelled?: boolean }
>

export interface GenerationService {
  enqueue(input: {
    projectPath: string
    /** 不传 = 默认集（第 1 集） */
    episodeId?: string
    segmentNo: number
    profileId?: string
    prompt: string
    audioRefs?: string[]
    references?: string[]
  }): GenerationTask
  list(input: { projectPath: string; episodeId?: string }): GenerationTask[]
  cancel(input: { projectPath: string; id: string }): void
  retry(input: { projectPath: string; id: string }): void
  rerun(input: { projectPath: string; id: string }): GenerationTask
  recover(input: { projectPath: string }): { interrupted: number }
  versions(input: { projectPath: string; episodeId?: string; segmentNo: number }): { file: string; version: number; bytes: number }[]
  runQueue(input: {
    projectPath: string
    /** 只跑该集排队的任务；不传 = 全项目队列（旧行为） */
    episodeId?: string
    executor: GenerationExecutor
    concurrency?: number
    maxAttempts?: number
    baseDelayMs?: number
    onRetry?: (info: { taskId: string; attempt: number; code: string }) => void
  }): Promise<{ processed: number; failed: number; retried: number; cancelled: number }>
}

export function createGenerationService(deps: {
  getDb: (path: string) => DatabaseSync | null
  /** 单段生成时自动解析参考图/参考音频；批量生成会显式传入，避免重复解析。 */
  referencesFor?: (projectPath: string, segmentNo: number, profileId?: string, episodeId?: string) => string[]
  audioRefsFor?: (projectPath: string, segmentNo: number, profileId?: string, episodeId?: string) => string[]
}): GenerationService {
  function rowToTask(row: Record<string, unknown>): GenerationTask {
    return {
      id: String(row['id']),
      segmentNo: Number(row['segment_no'] ?? 0),
      episodeId: row['episode_ref'] === null || row['episode_ref'] === undefined ? null : String(row['episode_ref']),
      episodeNo: row['episode_no'] === null || row['episode_no'] === undefined ? null : Number(row['episode_no']),
      version: Number(row['version']),
      state: String(row['state']),
      provider: String(row['provider']),
      profileId: (row['workflow_profile_id'] as string | null) ?? null,
      file: (row['file'] as string | null) ?? null,
      errorMessage: (row['error_message'] as string | null) ?? null,
      elapsedMs: row['elapsed_ms'] === null || row['elapsed_ms'] === undefined ? null : Number(row['elapsed_ms']),
      errorCode: (row['error_code'] as string | null) ?? null,
      request: row['request'] ? (JSON.parse(String(row['request'])) as Record<string, unknown>) : null
    }
  }

  function query(db: DatabaseSync, where = '', params: (string | number | null)[] = []): GenerationTask[] {
    const rows = db
      .prepare(
        `SELECT g.*, s.no AS segment_no, e.no AS episode_no,
                COALESCE(g.episode_id, s.episode_id) AS episode_ref
         FROM generation g
         JOIN segment s ON s.id = g.segment_id
         LEFT JOIN episode e ON e.id = COALESCE(g.episode_id, s.episode_id)
         ${where} ORDER BY g.rowid`
      )
      .all(...params) as Record<string, unknown>[]
    return rows.map(rowToTask)
  }

  return {
    enqueue({ projectPath, episodeId, segmentNo, profileId, prompt, audioRefs, references }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!prompt.trim()) throw appError('validate', 'VALIDATION', '提示词不能为空')
      // 多集段号会重复：先定集再取段，避免把第 2 集第 1 段当成第 1 集第 1 段
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const seg = { id: ref.id, episode_id: ref.episodeId }
      // 场景门禁：每段必须有可用场景图（手动覆盖时按覆盖列表校验），缺图直接拒绝，避免无场景盲生成
      assertSegmentScene(db, projectPath, segmentNo, episodeId, profileId)
      const resolvedRefs = references ?? deps.referencesFor?.(projectPath, segmentNo, profileId, episodeId) ?? []
      const resolvedAudioRefs = audioRefs ?? deps.audioRefsFor?.(projectPath, segmentNo, profileId, episodeId) ?? []
      const max = db.prepare('SELECT MAX(version) AS v FROM generation WHERE segment_id = ?').get(seg.id) as {
        v: number | null
      }
      const version = (max.v ?? 0) + 1
      const request: Record<string, unknown> = { prompt, references: resolvedRefs }
      const requestedAudio = resolvedAudioRefs.length
      if (profileId) {
        const p = db.prepare('SELECT capability FROM workflow_profile WHERE id = ?').get(profileId) as
          | { capability: string | null }
          | undefined
        if (!p) throw appError('validate', 'NOT_FOUND', '找不到工作流档案')
        const cap = p.capability ? (JSON.parse(p.capability) as { audioSlots?: number | unknown[] }) : {}
        const slots = Array.isArray(cap.audioSlots) ? cap.audioSlots.length : Number(cap.audioSlots ?? 0)
        if (requestedAudio > 0 && slots === 0) {
          throw appError('validate', 'VALIDATION', '工作流档案没有音频槽位，无法注入参考音频；请换带音频节点的工作流')
        }
        if (requestedAudio === 0 && slots > 0) {
          throw appError(
            'validate',
            'VALIDATION',
            '该工作流含音频输入（LoadAudio），但本段没有可用音色样本；请先绑定样本或换无音频档案'
          )
        }
        const effective = Math.min(requestedAudio, slots)
        request['audio'] = {
          requested: requestedAudio,
          effective,
          clips: resolvedAudioRefs.slice(0, effective),
          degradedReason: requestedAudio > 0 && slots === 0 ? 'no_audio_slot' : effective < requestedAudio ? 'not_enough_audio_slots' : null
        }
      } else if (requestedAudio > 0) {
        request['audio'] = { requested: requestedAudio, effective: 0, clips: [], degradedReason: 'no_workflow_profile' }
      }
      const id = randomUUID()
      const targetEpisodeId: string | null = seg.episode_id ?? resolveEpisode(db)?.id ?? null
      db.prepare(
        'INSERT INTO generation (id, segment_id, episode_id, version, provider, workflow_profile_id, request, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, seg.id, targetEpisodeId, version, 'runninghub', profileId ?? null, JSON.stringify(request), 'queued')
      return query(db, 'WHERE g.id = ?', [id])[0]!
    },

    list({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      if (!episodeId) return query(db)
      const episode = resolveEpisode(db, episodeId)
      if (!episode) return []
      return query(db, 'WHERE (s.episode_id = ? OR s.episode_id IS NULL)', [episode.id])
    },

    cancel({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT state FROM generation WHERE id = ?').get(id) as { state: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到任务')
      if (row.state !== 'queued' && row.state !== 'running') {
        throw appError('validate', 'VALIDATION', '只有排队中/运行中的任务可以中断；已完成、已失败或已中断的任务请用重试')
      }
      db.prepare("UPDATE generation SET state = 'cancelled' WHERE id = ?").run(id)
    },

    retry({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT state FROM generation WHERE id = ?').get(id) as { state: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到任务')
      if (row.state !== 'failed' && row.state !== 'cancelled') {
        throw appError('validate', 'VALIDATION', '只有失败/取消的任务可重试')
      }
      db.prepare("UPDATE generation SET state = 'queued', error_code = NULL WHERE id = ?").run(id)
    },

    versions({ projectPath, episodeId, segmentNo }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      // 指定集时先确认该集确有这一段，避免跨集同号段查错集
      if (!ref) {
        if (episodeId) throw appError('validate', 'NOT_FOUND', `第 ${segmentNo} 段不在该集`)
        return []
      }
      const episode = resolveEpisode(db, ref.episodeId)
      const seen = new Set<string>()
      const found: { file: string; version: number; bytes: number }[] = []
      const add = (rel: string, version: number): void => {
        const abs = join(projectPath, rel)
        if (!existsSync(abs)) return
        const key = process.platform === 'win32' ? abs.toLowerCase() : abs
        if (seen.has(key)) return
        seen.add(key)
        found.push({ file: rel, version, bytes: statSync(abs).size })
      }
      const scanDir = (relDir: string): void => {
        const dir = join(projectPath, relDir)
        if (!existsSync(dir)) return
        for (const f of readdirSync(dir)) {
          const version = videoVersionFromName(f)
          if (version === null) continue
          add(`${relDir}/${f}`, version)
        }
      }
      // 1) DB 记录的相对路径优先：旧项目指向 生成/段NN/...，新项目指向 生成/第NN集/段NN/...
      const rows = db
        .prepare("SELECT version, file FROM generation WHERE segment_id = ? AND file IS NOT NULL AND file <> '' ORDER BY version")
        .all(ref.id) as { version: number; file: string }[]
      for (const row of rows) add(row.file, Number(row.version))
      // 2) 本集新目录：DB 行被清掉/文件是外部写入时仍能读回
      scanDir(generationSegmentDir(ref.episodeNo, segmentNo))
      // 3) 旧扁平目录兜底（只对默认集：v13 之前的多集项目只有默认集用过旧路径）
      if (episode && isDefaultEpisode(db, episode)) scanDir(legacySegmentDir(segmentNo))
      return found.sort((a, b) => a.version - b.version)
    },

    recover({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const r = db
        .prepare("UPDATE generation SET state = 'failed', error_code = 'INTERRUPTED' WHERE state = 'running'")
        .run()
      return { interrupted: Number(r.changes ?? 0) }
    },

    rerun({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM generation WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到任务')
      const segNo = db.prepare(
        'SELECT s.no, s.episode_id FROM generation g JOIN segment s ON s.id = g.segment_id WHERE g.id = ?'
      ).get(id) as { no: number; episode_id: string | null } | undefined
      if (!segNo) throw appError('validate', 'NOT_FOUND', '找不到任务对应分段')
      const profileId = (row['workflow_profile_id'] as string | null) ?? undefined
      assertSegmentScene(db, projectPath, segNo.no, segNo.episode_id ?? undefined, profileId)
      const segId = String(row['segment_id'])
      // 重跑按当前配置重新解析参考图：段级手动覆盖（ref_override）改过之后能立即生效
      const oldRequest = row['request'] ? (JSON.parse(String(row['request'])) as Record<string, unknown>) : {}
      const freshRefs = deps.referencesFor?.(projectPath, segNo.no, profileId, segNo.episode_id ?? undefined)
      const request = freshRefs !== undefined ? { ...oldRequest, references: freshRefs } : oldRequest
      const max = db.prepare('SELECT MAX(version) AS v FROM generation WHERE segment_id = ?').get(segId) as {
        v: number | null
      }
      const version = (max.v ?? 0) + 1
      const newId = randomUUID()
      db.prepare(
        'INSERT INTO generation (id, segment_id, episode_id, version, provider, workflow_profile_id, request, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        newId,
        segId,
        segNo.episode_id ?? (row['episode_id'] as string | null) ?? null,
        version,
        String(row['provider']),
        (row['workflow_profile_id'] as string | null) ?? null,
        JSON.stringify(request),
        'queued'
      )
      return query(db, 'WHERE g.id = ?', [newId])[0]!
    },

    async runQueue({ projectPath, episodeId, executor, concurrency = 1, maxAttempts, baseDelayMs, onRetry }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      // 按集跑队列：只消费本集任务，避免在 A 集点「运行」把 B 集排队任务一起跑掉
      const episode = episodeId ? resolveEpisode(db, episodeId) : null
      const readSetting = (key: string, fallback: number): number => {
        const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined
        const n = Number(row?.value ?? fallback)
        return Number.isFinite(n) ? n : fallback
      }
      const attempts = Math.max(1, maxAttempts ?? readSetting('retry.maxAttempts', 3))
      const delayBase = Math.max(0, baseDelayMs ?? readSetting('retry.baseDelayMs', 1000))
      let processed = 0
      let failed = 0
      let retried = 0
      let cancelled = 0

      const pick = (): GenerationTask[] =>
        episode
          ? query(
              db,
              "WHERE g.state = 'queued' AND (g.episode_id = ? OR s.episode_id = ? OR s.episode_id IS NULL)",
              [episode.id, episode.id]
            ).slice(0, Math.max(1, concurrency))
          : query(db, "WHERE g.state = 'queued'").slice(0, Math.max(1, concurrency))
      // 带条件的 claim：取消可能发生在 pick 与 claim 之间，只允许 queued → running
      const claim = db.prepare("UPDATE generation SET state = 'running' WHERE id = ? AND state = 'queued'")
      const done = db.prepare(
        "UPDATE generation SET state = 'done', file = ?, cost = ?, elapsed_ms = ? WHERE id = ? AND state = 'running'"
      )
      const fail = db.prepare(
        "UPDATE generation SET state = 'failed', error_code = ?, error_message = ? WHERE id = ? AND state = 'running'"
      )
      const cancelStmt = db.prepare("UPDATE generation SET state = 'cancelled' WHERE id = ?")
      const stateStmt = db.prepare('SELECT state FROM generation WHERE id = ?')
      const isCancelled = (id: string): boolean =>
        (stateStmt.get(id) as { state?: string } | undefined)?.state === 'cancelled'
      const argsOf = (task: GenerationTask): Parameters<GenerationExecutor>[0] => {
        const req = task.request ?? {}
        return {
          id: task.id,
          segmentNo: task.segmentNo,
          episodeId: task.episodeId,
          episodeNo: task.episodeNo,
          version: task.version,
          prompt: String(req['prompt'] ?? ''),
          references: (req['references'] as string[] | undefined) ?? [],
          audioRefs: (req['audio'] as { clips?: string[] } | undefined)?.clips ?? []
        }
      }

      while (true) {
        const batch = pick()
        if (batch.length === 0) break
        for (const task of batch) {
          // 开始前：已被取消的任务直接跳过，不落库、不记账
          if (isCancelled(task.id)) continue
          const claimed = claim.run(task.id)
          if (Number(claimed.changes ?? 0) === 0) continue
          if (isCancelled(task.id)) continue
          processed++

          let result = await executor(argsOf(task))
          let attempt = 1
          while (!result.ok && result.retryable && !result.cancelled && attempt < attempts) {
            if (isCancelled(task.id)) break
            onRetry?.({ taskId: task.id, attempt, code: result.code })
            retried++
            if (delayBase > 0) await new Promise((r) => setTimeout(r, delayBase * 2 ** (attempt - 1)))
            if (isCancelled(task.id)) break
            attempt++
            result = await executor(argsOf(task))
          }

          // 等待期间被中断：远程任务无法退款，但本地不再落库/记账
          if (isCancelled(task.id) || (!result.ok && result.cancelled === true)) {
            cancelled++
            if (!isCancelled(task.id)) cancelStmt.run(task.id)
            continue
          }
          if (result.ok) {
            const written = done.run(result.file, result.cost ? JSON.stringify(result.cost) : null, result.elapsedMs ?? null, task.id)
            if (Number(written.changes ?? 0) === 0 && isCancelled(task.id)) cancelled++
          } else {
            failed++
            fail.run(result.code, result.message, task.id)
          }
        }
      }
      return { processed, failed, retried, cancelled }
    }
  }
}
