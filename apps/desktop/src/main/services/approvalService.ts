import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { resolveEpisode, resolveSegmentRef } from './episodeService'

export interface ApprovalRow {
  segmentNo: number
  version: number
  file: string | null
  verdict: string | null
  note: string | null
  at: string | null
}

export interface ApprovalService {
  list(input: { projectPath: string; episodeId?: string }): ApprovalRow[]
  submit(input: {
    projectPath: string
    episodeId?: string
    segmentNo: number
    verdict: 'pass' | 'reject'
    note?: string
  }): ApprovalRow
  batchPass(input: { projectPath: string; episodeId?: string }): { passed: number; skipped: number }
}

export function createApprovalService(deps: { getDb: (path: string) => DatabaseSync | null }): ApprovalService {
  /** 审批范围：不传集时落到默认集（多集之后按 no 审批必须限定在集内）。 */
  function scope(db: DatabaseSync, episodeId?: string): string {
    const episode = resolveEpisode(db, episodeId)
    if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')
    return episode.id
  }

  return {
    list({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const scopeId = scope(db, episodeId)
      const segs = db
        .prepare('SELECT id, no FROM segment WHERE (episode_id = ? OR episode_id IS NULL) ORDER BY no')
        .all(scopeId) as { id: string; no: number }[]
      return segs.map((seg) => {
        const gen = db
          .prepare(
            `SELECT version, file FROM generation
             WHERE segment_id = ? AND state = 'done'
               AND (request IS NULL OR request NOT LIKE '%"shotId"%')
             ORDER BY version DESC LIMIT 1`
          )
          .get(seg.id) as { version: number; file: string | null } | undefined
        const appr = db
          .prepare('SELECT verdict, note, at FROM approval WHERE segment_id = ? ORDER BY rowid DESC LIMIT 1')
          .get(seg.id) as { verdict: string; note: string | null; at: string } | undefined
        return {
          segmentNo: seg.no,
          version: gen?.version ?? 0,
          file: gen?.file ?? null,
          verdict: appr?.verdict ?? null,
          note: appr?.note ?? null,
          at: appr?.at ?? null
        }
      })
    },

    batchPass({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const scopeId = scope(db, episodeId)
      const rows = this.list({ projectPath, episodeId: scopeId })
      let passed = 0
      let skipped = 0
      for (const row of rows) {
        if (!row.file || row.verdict === 'pass') {
          skipped++
          continue
        }
        this.submit({ projectPath, episodeId: scopeId, segmentNo: row.segmentNo, verdict: 'pass', note: '批量通过' })
        passed++
      }
      return { passed, skipped }
    },

    submit({ projectPath, episodeId, segmentNo, verdict, note }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const seg = { id: ref.id, episode_id: ref.episodeId }
      const gen = db
        .prepare(
          `SELECT version FROM generation
           WHERE segment_id = ? AND state = 'done'
             AND (request IS NULL OR request NOT LIKE '%"shotId"%')
           ORDER BY version DESC LIMIT 1`
        )
        .get(seg.id) as { version: number } | undefined
      if (!gen) throw appError('validate', 'VALIDATION', `第 ${segmentNo} 段还没有生成成功的版本`)
      if (verdict === 'reject' && !note?.trim()) {
        throw appError('validate', 'VALIDATION', '驳回必须填写原因')
      }
      db.prepare(
        'INSERT INTO approval (id, segment_id, episode_id, version, verdict, note, at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(
        randomUUID(),
        seg.id,
        seg.episode_id,
        gen.version,
        verdict,
        note ?? null,
        new Date().toISOString()
      )
      db.prepare('UPDATE segment SET status = ? WHERE id = ?').run(verdict === 'pass' ? 'approved' : 'rejected', seg.id)
      return { segmentNo, version: gen.version, file: null, verdict, note: note ?? null, at: new Date().toISOString() }
    }
  }
}
