import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import type { GenerationCost } from './generationService'

export interface CostSummary {
  tasks: number
  done: number
  failed: number
  totals: Record<string, number>
  perTaskEstimate: number
  budget: number
  exceeded: boolean
}

export interface CostService {
  summary(input: { projectPath: string }): CostSummary
  setEstimate(input: { projectPath: string; perTask?: number; budget?: number }): CostSummary
}

function getSetting(db: DatabaseSync, key: string): number {
  const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined
  const n = Number(row?.value ?? 0)
  return Number.isFinite(n) ? n : 0
}

function putSetting(db: DatabaseSync, key: string, value: number): void {
  db.prepare(
    'INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value))
}

export function createCostService(deps: { getDb: (path: string) => DatabaseSync | null }): CostService {
  function build(db: DatabaseSync): CostSummary {
    const rows = db.prepare('SELECT state, cost FROM generation').all() as {
      state: string
      cost: string | null
    }[]
    const totals: Record<string, number> = {}
    let done = 0
    let failed = 0
    for (const r of rows) {
      if (r.state === 'done') done++
      if (r.state === 'failed') failed++
      if (!r.cost) continue
      try {
        const cost = JSON.parse(r.cost) as GenerationCost
        totals[cost.unit] = (totals[cost.unit] ?? 0) + cost.amount
      } catch {
        // 忽略坏记录
      }
    }
    const perTaskEstimate = getSetting(db, 'cost.perTaskEstimate')
    const budget = getSetting(db, 'cost.budget')
    const spent = Object.values(totals).reduce((a, b) => a + b, 0)
    return {
      tasks: rows.length,
      done,
      failed,
      totals,
      perTaskEstimate,
      budget,
      exceeded: budget > 0 && spent > budget
    }
  }

  return {
    summary({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      return build(db)
    },

    setEstimate({ projectPath, perTask, budget }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (perTask !== undefined) putSetting(db, 'cost.perTaskEstimate', Math.max(0, perTask))
      if (budget !== undefined) putSetting(db, 'cost.budget', Math.max(0, budget))
      return build(db)
    }
  }
}
