import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'

export interface GenerationTask {
  id: string
  segmentNo: number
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
  version: number
  prompt: string
  references: string[]
  audioRefs?: string[]
}) => Promise<
  | { ok: true; file: string; cost?: GenerationCost; elapsedMs?: number }
  | { ok: false; code: string; message: string; retryable?: boolean }
>

export interface GenerationService {
  enqueue(input: {
    projectPath: string
    segmentNo: number
    profileId?: string
    prompt: string
    audioRefs?: string[]
    references?: string[]
  }): GenerationTask
  list(input: { projectPath: string }): GenerationTask[]
  cancel(input: { projectPath: string; id: string }): void
  retry(input: { projectPath: string; id: string }): void
  rerun(input: { projectPath: string; id: string }): GenerationTask
  recover(input: { projectPath: string }): { interrupted: number }
  versions(input: { projectPath: string; segmentNo: number }): { file: string; version: number; bytes: number }[]
  runQueue(input: {
    projectPath: string
    executor: GenerationExecutor
    concurrency?: number
    maxAttempts?: number
    baseDelayMs?: number
    onRetry?: (info: { taskId: string; attempt: number; code: string }) => void
  }): Promise<{ processed: number; failed: number; retried: number }>
}

export function createGenerationService(deps: { getDb: (path: string) => DatabaseSync | null }): GenerationService {
  function rowToTask(row: Record<string, unknown>): GenerationTask {
    return {
      id: String(row['id']),
      segmentNo: Number(row['segment_no'] ?? 0),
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
        `SELECT g.*, s.no AS segment_no FROM generation g JOIN segment s ON s.id = g.segment_id ${where} ORDER BY g.rowid`
      )
      .all(...params) as Record<string, unknown>[]
    return rows.map(rowToTask)
  }

  return {
    enqueue({ projectPath, segmentNo, profileId, prompt, audioRefs, references }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!prompt.trim()) throw appError('validate', 'VALIDATION', '提示词不能为空')
      const seg = db.prepare('SELECT id FROM segment WHERE no = ?').get(segmentNo) as { id: string } | undefined
      if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const max = db.prepare('SELECT MAX(version) AS v FROM generation WHERE segment_id = ?').get(seg.id) as {
        v: number | null
      }
      const version = (max.v ?? 0) + 1
      const request: Record<string, unknown> = { prompt, references: references ?? [] }
      const requestedAudio = audioRefs?.length ?? 0
      if (profileId) {
        const p = db.prepare('SELECT capability FROM workflow_profile WHERE id = ?').get(profileId) as
          | { capability: string | null }
          | undefined
        if (!p) throw appError('validate', 'NOT_FOUND', '找不到工作流档案')
        const cap = p.capability ? (JSON.parse(p.capability) as { audioSlots?: number }) : {}
        const slots = cap.audioSlots ?? 0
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
          clips: (audioRefs ?? []).slice(0, effective),
          degradedReason: requestedAudio > 0 && slots === 0 ? 'no_audio_slot' : effective < requestedAudio ? 'not_enough_audio_slots' : null
        }
      } else if (requestedAudio > 0) {
        request['audio'] = { requested: requestedAudio, effective: 0, clips: [], degradedReason: 'no_workflow_profile' }
      }
      const id = randomUUID()
      db.prepare(
        'INSERT INTO generation (id, segment_id, version, provider, workflow_profile_id, request, state) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(id, seg.id, version, 'runninghub', profileId ?? null, JSON.stringify(request), 'queued')
      return query(db, 'WHERE g.id = ?', [id])[0]!
    },

    list({ projectPath }) {
      const db = deps.getDb(projectPath)
      return db ? query(db) : []
    },

    cancel({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT state FROM generation WHERE id = ?').get(id) as { state: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到任务')
      if (row.state === 'done') throw appError('validate', 'VALIDATION', '已完成的任务不能取消')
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

    versions({ projectPath, segmentNo }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const dir = join(projectPath, '生成', `段${String(segmentNo).padStart(2, '0')}`)
      if (!existsSync(dir)) return []
      return readdirSync(dir)
        .filter((f) => /^段\d+-V\d+\.(mp4|webm|mov)$/i.test(f))
        .map((f) => {
          const m = /-V(\d+)\./i.exec(f)
          return { file: `生成/段${String(segmentNo).padStart(2, '0')}/${f}`, version: Number(m?.[1] ?? 0), bytes: statSync(join(dir, f)).size }
        })
        .sort((a, b) => a.version - b.version)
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
      const segId = String(row['segment_id'])
      const max = db.prepare('SELECT MAX(version) AS v FROM generation WHERE segment_id = ?').get(segId) as {
        v: number | null
      }
      const version = (max.v ?? 0) + 1
      const newId = randomUUID()
      db.prepare(
        'INSERT INTO generation (id, segment_id, version, provider, workflow_profile_id, request, state) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        newId,
        segId,
        version,
        String(row['provider']),
        (row['workflow_profile_id'] as string | null) ?? null,
        (row['request'] as string | null) ?? null,
        'queued'
      )
      return query(db, 'WHERE g.id = ?', [newId])[0]!
    },

    async runQueue({ projectPath, executor, concurrency = 1, maxAttempts, baseDelayMs, onRetry }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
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

      const pick = (): GenerationTask[] => query(db, "WHERE g.state = 'queued'").slice(0, Math.max(1, concurrency))
      const claim = db.prepare("UPDATE generation SET state = 'running' WHERE id = ?")
      const done = db.prepare("UPDATE generation SET state = 'done', file = ?, cost = ?, elapsed_ms = ? WHERE id = ?")
      const fail = db.prepare("UPDATE generation SET state = 'failed', error_code = ?, error_message = ? WHERE id = ?")

      while (true) {
        const batch = pick()
        if (batch.length === 0) break
        for (const task of batch) {
          claim.run(task.id)
          processed++
          const req = task.request ?? {}
          let result = await executor({
            id: task.id,
            segmentNo: task.segmentNo,
            version: task.version,
            prompt: String(req['prompt'] ?? ''),
            references: (req['references'] as string[] | undefined) ?? [],
            audioRefs: ((req['audio'] as { clips?: string[] } | undefined)?.clips ?? [])
          })
          let attempt = 1
          while (!result.ok && result.retryable && attempt < attempts) {
            onRetry?.({ taskId: task.id, attempt, code: result.code })
            retried++
            if (delayBase > 0) await new Promise((r) => setTimeout(r, delayBase * 2 ** (attempt - 1)))
            attempt++
            result = await executor({
              id: task.id,
              segmentNo: task.segmentNo,
              version: task.version,
              prompt: String(req['prompt'] ?? ''),
              references: (req['references'] as string[] | undefined) ?? []
            })
          }
          if (result.ok) {
            done.run(result.file, result.cost ? JSON.stringify(result.cost) : null, result.elapsedMs ?? null, task.id)
          } else {
            failed++
            fail.run(result.code, result.message, task.id)
          }
        }
      }
      return { processed, failed, retried }
    }
  }
}
