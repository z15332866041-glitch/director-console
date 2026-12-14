import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptStructuredSchema } from '@dc/contracts'

export interface ExportResult {
  files: string[]
  counts: { segments: number; shots: number; dialogue: number }
}

export interface ExportService {
  deliverables(input: { projectPath: string }): ExportResult
}

export function createExportService(deps: { getDb: (path: string) => DatabaseSync | null }): ExportService {
  return {
    deliverables({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      // 多集之后段号只在集内唯一：按「集 → 段」排序，清单里带上集号
      const segs = db
        .prepare(
          `SELECT s.*, COALESCE(e.no, 1) AS episode_no
           FROM segment s LEFT JOIN episode e ON e.id = s.episode_id
           ORDER BY COALESCE(e.no, 1), s.no`
        )
        .all() as Record<string, unknown>[]
      if (segs.length === 0) throw appError('validate', 'VALIDATION', '还没有分镜，先到分镜页生成')

      const docRows = db
        .prepare(
          `SELECT d.episode_id, d.structured, COALESCE(e.no, 1) AS episode_no
           FROM script_doc d LEFT JOIN episode e ON e.id = d.episode_id
           WHERE d.structured IS NOT NULL
           ORDER BY COALESCE(e.no, 1) ASC, d.rowid DESC`
        )
        .all() as { episode_id: string | null; structured: string; episode_no: number }[]
      const seenEpisodes = new Set<string>()
      const dialogue: { sceneIndex: number; speaker: string; text: string; kind: string }[] = []
      for (const row of docRows) {
        const key = row.episode_id ?? '__default__'
        if (seenEpisodes.has(key)) continue
        seenEpisodes.add(key)
        const parsed = ScriptStructuredSchema.parse(JSON.parse(row.structured))
        for (const d of parsed.extraction?.dialogue ?? []) {
          dialogue.push(d)
        }
      }

      const dir = join(projectPath, '交付')
      mkdirSync(dir, { recursive: true })
      const files: string[] = []

      // 成片清单
      const list: string[] = ['# 成片清单', '', '| 集 | 段 | 版本 | 文件 | 时长 | 审批 |', '|---|---|---|---|---|---|']
      let totalShots = 0
      for (const seg of segs) {
        const gen = db
          .prepare(
            `SELECT version, file FROM generation
             WHERE segment_id = ? AND state = 'done'
               AND (request IS NULL OR request NOT LIKE '%"shotId"%')
             ORDER BY version DESC LIMIT 1`
          )
          .get(String(seg['id'])) as { version: number; file: string | null } | undefined
        const appr = db
          .prepare('SELECT verdict FROM approval WHERE segment_id = ? ORDER BY rowid DESC LIMIT 1')
          .get(String(seg['id'])) as { verdict: string } | undefined
        const shots = db.prepare('SELECT COUNT(*) AS c FROM shot WHERE segment_id = ?').get(String(seg['id'])) as { c: number }
        totalShots += Number(shots.c)
        list.push(
          `| ${seg['episode_no']} | ${seg['no']} | v${gen?.version ?? '—'} | ${gen?.file ?? '未生成'} | ${Number(seg['actual_sec']).toFixed(2)}s | ${
            appr?.verdict ?? '待审'
          } |`
        )
      }
      const listFile = join(dir, '成片清单.md')
      writeFileSync(listFile, list.join('\n'), 'utf-8')
      files.push(listFile)

      // 配音脚本
      const voice: string[] = ['# 配音脚本', '', '| # | 场 | 说话人 | 台词 | 类型 |', '|---|---|---|---|---|']
      dialogue.forEach((d, i) => {
        voice.push(`| ${i + 1} | ${d.sceneIndex} | ${d.speaker} | ${d.text.replace(/\|/g, '｜')} | ${d.kind} |`)
      })
      if (dialogue.length === 0) voice.push('| — | — | — | 暂无台词（先做结构化抽取） | — |')
      const voiceFile = join(dir, '配音脚本.md')
      writeFileSync(voiceFile, voice.join('\n'), 'utf-8')
      files.push(voiceFile)

      // 时间码表
      const csv: string[] = ['集,段,镜,起始s,结束s,时长s,景别,机位,画面,台词,说话人']
      for (const seg of segs) {
        const shots = db.prepare('SELECT * FROM shot WHERE segment_id = ? ORDER BY no').all(String(seg['id'])) as Record<string, unknown>[]
        let cursor = 0
        for (const s of shots) {
          const start = cursor
          cursor += Number(s['dur_sec'])
          const esc = (v: unknown): string => `"${String(v ?? '').replace(/"/g, '""')}"`
          csv.push(
            [
              seg['episode_no'],
              seg['no'],
              s['no'],
              start.toFixed(2),
              cursor.toFixed(2),
              Number(s['dur_sec']).toFixed(2),
              esc(s['size']),
              esc(s['camera']),
              esc(s['visual']),
              esc(s['line']),
              esc(s['speaker'])
            ].join(',')
          )
        }
      }
      const csvFile = join(dir, '时间码表.csv')
      writeFileSync(csvFile, '\uFEFF' + csv.join('\r\n'), 'utf-8')
      files.push(csvFile)

      return {
        files,
        counts: { segments: segs.length, shots: totalShots, dialogue: dialogue.length }
      }
    }
  }
}
