import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'

export type UsageKind = 'llm' | 'image' | 'video' | 'voice'

export interface UsageEntry {
  id: string
  at: string
  kind: UsageKind
  /** 这条账归属的集；NULL = 全项目（迁移前历史账目 / 无集上下文的全局调用） */
  episodeId: string | null
  provider: string | null
  model: string | null
  promptTokens: number
  completionTokens: number
  costAmount: number
  costUnit: string | null
  refId: string | null
  meta: unknown
}

export interface UsageSummary {
  totals: { kind: UsageKind; count: number; promptTokens: number; completionTokens: number; cost: number }[]
  byProvider: { provider: string; count: number; cost: number }[]
}

export interface UsageService {
  record(input: {
    projectPath: string
    kind: UsageKind
    /** 当前集；全局设置/连通性测试等无集上下文的调用不传 */
    episodeId?: string
    provider?: string
    model?: string
    promptTokens?: number
    completionTokens?: number
    costAmount?: number
    costUnit?: string
    refId?: string
    meta?: unknown
  }): void
  /** episodeId 不传 = 全项目口径 */
  list(input: { projectPath: string; episodeId?: string; kind?: UsageKind; from?: string; to?: string; limit?: number }): UsageEntry[]
  /** episodeId 不传 = 全项目口径 */
  summary(input: { projectPath: string; episodeId?: string; from?: string; to?: string }): UsageSummary
}

export function createUsageService(deps: { getDb: (path: string) => DatabaseSync | null }): UsageService {
  function where(input: {
    episodeId?: string
    kind?: UsageKind
    from?: string
    to?: string
  }): { sql: string; params: (string | number)[] } {
    const clauses: string[] = []
    const params: (string | number)[] = []
    // 传集 = 只看本集（NULL 的历史账目不混进来）；不传 = 全项目
    if (input.episodeId) {
      clauses.push('episode_id = ?')
      params.push(input.episodeId)
    }
    if (input.kind) {
      clauses.push('kind = ?')
      params.push(input.kind)
    }
    if (input.from) {
      clauses.push('at >= ?')
      params.push(input.from)
    }
    if (input.to) {
      clauses.push('at <= ?')
      params.push(input.to)
    }
    return { sql: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params }
  }

  return {
    record(input) {
      const db = deps.getDb(input.projectPath)
      if (!db) return
      db.prepare(
        'INSERT INTO usage_log (id, at, kind, episode_id, provider, model, prompt_tokens, completion_tokens, cost_amount, cost_unit, ref_id, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        randomUUID(),
        new Date().toISOString(),
        input.kind,
        input.episodeId ?? null,
        input.provider ?? null,
        input.model ?? null,
        input.promptTokens ?? 0,
        input.completionTokens ?? 0,
        input.costAmount ?? 0,
        input.costUnit ?? null,
        input.refId ?? null,
        input.meta === undefined ? null : JSON.stringify(input.meta)
      )
    },

    list(input) {
      const db = deps.getDb(input.projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const w = where(input)
      const rows = db
        .prepare(`SELECT * FROM usage_log ${w.sql} ORDER BY rowid DESC LIMIT ?`)
        .all(...w.params, input.limit ?? 200) as Record<string, unknown>[]
      return rows.map((r) => ({
        id: String(r['id']),
        at: String(r['at']),
        kind: String(r['kind']) as UsageKind,
        episodeId: (r['episode_id'] as string | null) ?? null,
        provider: (r['provider'] as string | null) ?? null,
        model: (r['model'] as string | null) ?? null,
        promptTokens: Number(r['prompt_tokens'] ?? 0),
        completionTokens: Number(r['completion_tokens'] ?? 0),
        costAmount: Number(r['cost_amount'] ?? 0),
        costUnit: (r['cost_unit'] as string | null) ?? null,
        refId: (r['ref_id'] as string | null) ?? null,
        meta: r['meta'] ? JSON.parse(String(r['meta'])) : null
      }))
    },

    summary(input) {
      const db = deps.getDb(input.projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const w = where(input)
      const rows = db
        .prepare(
          `SELECT kind, COUNT(*) AS c, SUM(prompt_tokens) AS p, SUM(completion_tokens) AS t, SUM(cost_amount) AS cost FROM usage_log ${w.sql} GROUP BY kind`
        )
        .all(...w.params) as { kind: string; c: number; p: number; t: number; cost: number }[]
      const providers = db
        .prepare(`SELECT provider, COUNT(*) AS c, SUM(cost_amount) AS cost FROM usage_log ${w.sql} GROUP BY provider`)
        .all(...w.params) as { provider: string | null; c: number; cost: number }[]
      return {
        totals: rows.map((r) => ({
          kind: r.kind as UsageKind,
          count: Number(r.c),
          promptTokens: Number(r.p ?? 0),
          completionTokens: Number(r.t ?? 0),
          cost: Number(r.cost ?? 0)
        })),
        byProvider: providers.map((r) => ({ provider: r.provider ?? 'unknown', count: Number(r.c), cost: Number(r.cost ?? 0) }))
      }
    }
  }
}
