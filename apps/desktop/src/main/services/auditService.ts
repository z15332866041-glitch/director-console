import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { sanitizeForExport } from './sanitize'

export interface AuditEntry {
  id: string
  at: string
  actor: string
  action: string
  target: string | null
  payload: unknown
}

export interface AuditService {
  record(input: {
    projectPath: string
    action: string
    target?: string
    payload?: unknown
    actor?: string
  }): void
  list(input: { projectPath: string; action?: string; limit?: number }): AuditEntry[]
}

export function createAuditService(deps: { getDb: (path: string) => DatabaseSync | null }): AuditService {
  return {
    record({ projectPath, action, target, payload, actor }) {
      const db = deps.getDb(projectPath)
      if (!db) return
      db.prepare('INSERT INTO audit_log (id, at, actor, action, target, payload) VALUES (?, ?, ?, ?, ?, ?)').run(
        randomUUID(),
        new Date().toISOString(),
        actor ?? 'user',
        action,
        target ?? null,
        payload === undefined ? null : JSON.stringify(sanitizeForExport(payload))
      )
    },

    list({ projectPath, action, limit = 200 }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const rows = action
        ? (db.prepare('SELECT * FROM audit_log WHERE action = ? ORDER BY rowid DESC LIMIT ?').all(action, limit) as Record<string, unknown>[])
        : (db.prepare('SELECT * FROM audit_log ORDER BY rowid DESC LIMIT ?').all(limit) as Record<string, unknown>[])
      return rows.map((r) => ({
        id: String(r['id']),
        at: String(r['at']),
        actor: String(r['actor']),
        action: String(r['action']),
        target: (r['target'] as string | null) ?? null,
        payload: r['payload'] ? JSON.parse(String(r['payload'])) : null
      }))
    }
  }
}
