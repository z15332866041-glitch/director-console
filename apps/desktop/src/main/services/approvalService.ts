import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { commitAll } from './workspaceService'
import { resolveEpisode } from './episodeService'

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
  submit(input: { projectPath: string; segmentNo: number; verdict: 'pass' | 'reject'; note?: string }): ApprovalRow
  batchPass(input: { projectPath: string }): { passed: number; skipped: number }
}

export function createApprovalService(deps: { getDb: (path: string) => DatabaseSync | null }): ApprovalService {
  return {
    list({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const episode = episodeId ? resolveEpisode(db, episodeId) : null
      const segs = episode
        ? (db
            .prepare('SELECT id, no FROM segment WHERE (episode_id = ? OR episode_id IS NULL) ORDER BY no')
            .all(episode.id) as { id: string; no: number }[])
        : (db.prepare('SELECT id, no FROM segment ORDER BY no').all() as { id: string; no: number }[])
      return segs.map((seg) => {
        const gen = db
          .prepare("SELECT version, file FROM generation WHERE segment_id = ? AND state = 'done' ORDER BY version DESC LIMIT 1")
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

    batchPass({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const rows = this.list({ projectPath })
      let passed = 0
      let skipped = 0
      for (const row of rows) {
        if (!row.file || row.verdict === 'pass') {
          skipped++
          continue
        }
        this.submit({ projectPath, segmentNo: row.segmentNo, verdict: 'pass', note: '批量通过' })
        passed++
      }
      return { passed, skipped }
    },

    submit({ projectPath, segmentNo, verdict, note }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const seg = db.prepare('SELECT id, episode_id FROM segment WHERE no = ?').get(segmentNo) as
        | { id: string; episode_id: string | null }
        | undefined
      if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const gen = db
        .prepare("SELECT version FROM generation WHERE segment_id = ? AND state = 'done' ORDER BY version DESC LIMIT 1")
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
        seg.episode_id ?? resolveEpisode(db)?.id ?? null,
        gen.version,
        verdict,
        note ?? null,
        new Date().toISOString()
      )
      db.prepare('UPDATE segment SET status = ? WHERE id = ?').run(verdict === 'pass' ? 'approved' : 'rejected', seg.id)
      commitAll(projectPath, `[⑧审批] 第 ${segmentNo} 段 v${gen.version}: ${verdict === 'pass' ? '通过' : '驳回'}`)
      return { segmentNo, version: gen.version, file: null, verdict, note: note ?? null, at: new Date().toISOString() }
    }
  }
}
