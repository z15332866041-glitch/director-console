import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { commitAll } from './workspaceService'

export interface VlmFinding {
  image: string
  verdict: 'pass' | 'suspect'
  reason: string
}

export type VlmAnalyzer = (input: { images: string[] }) => Promise<{ ok: true; data: VlmFinding[] } | { ok: false; error: unknown }>

export interface VlmService {
  check(input: { projectPath: string; images: string[]; analyze: VlmAnalyzer }): Promise<{
    enabled: boolean
    findings: VlmFinding[]
    cost: number
  }>
  setEnabled(input: { projectPath: string; enabled: boolean; costPerCheck?: number }): { enabled: boolean; costPerCheck: number }
}

function getSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function createVlmService(deps: { getDb: (path: string) => DatabaseSync | null }): VlmService {
  return {
    setEnabled({ projectPath, enabled, costPerCheck }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
        'qc.vlm.enabled',
        enabled ? '1' : '0'
      )
      if (costPerCheck !== undefined) {
        db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
          'qc.vlm.costPerCheck',
          String(Math.max(0, costPerCheck))
        )
      }
      return { enabled, costPerCheck: Number(getSetting(db, 'qc.vlm.costPerCheck') ?? 0) }
    },

    async check({ projectPath, images, analyze }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      // 默认开启：只有用户显式关掉（写入 '0'）才拒绝
      if (getSetting(db, 'qc.vlm.enabled') === '0') {
        throw appError('validate', 'VALIDATION', 'VLM 抽检已关闭，请先在设置页开启')
      }
      if (images.length === 0) throw appError('validate', 'VALIDATION', '没有抽检图片')
      const r = await analyze({ images })
      if (!r.ok) throw r.error
      const cost = Number(getSetting(db, 'qc.vlm.costPerCheck') ?? 0) * images.length
      const payload = { at: new Date().toISOString(), images, findings: r.data, cost }
      mkdirSync(join(projectPath, '质检'), { recursive: true })
      writeFileSync(join(projectPath, '质检', 'VLM抽检.json'), JSON.stringify(payload, null, 2), 'utf-8')
      commitAll(projectPath, `[⑦质检] VLM 抽检: ${images.length} 张，可疑 ${r.data.filter((f) => f.verdict === 'suspect').length}`)
      return { enabled: true, findings: r.data, cost }
    }
  }
}
