import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptStructuredSchema } from '@dc/contracts'
import type { ShotDraft } from '@dc/contracts'
import { planSegments, validateStoryboard } from '@dc/core'
import type { Issue } from '@dc/core'
import { buildStoryboardRequest, parseStoryboard } from './storyboardPrompt'
import { commitAll } from './workspaceService'
import type { LlmLike } from './scriptService'

export interface StoryboardResult {
  segments: number
  shots: number
  totalSec: number
  notes: string[]
}

export interface StoryboardShotRow {
  id: string
  segmentNo: number
  no: number
  durSec: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
  sound: string | null
}

export interface StoryboardView {
  segments: { no: number; timing: { requestedSec: number; frames: number; actualSec: number; contentSec: number }; shots: StoryboardShotRow[] }[]
}

export interface StoryboardService {
  get(input: { projectPath: string }): StoryboardView
  save(input: { projectPath: string; shots: ShotDraft[] }): StoryboardResult
  validate(input: { projectPath: string }): { issues: Issue[]; errors: number; warnings: number }
  generate(input: {
    projectPath: string
    llm: LlmLike
    mode: 'all' | 'batch'
    sceneFrom?: number
    sceneTo?: number
  }): Promise<StoryboardResult>
}

export function createStoryboardService(deps: { getDb: (path: string) => DatabaseSync | null }): StoryboardService {
  return {
    get({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return { segments: [] }
      const segs = db.prepare('SELECT * FROM segment ORDER BY no').all() as Record<string, unknown>[]
      return {
        segments: segs.map((g) => {
          const shots = db
            .prepare('SELECT * FROM shot WHERE segment_id = ? ORDER BY no')
            .all(String(g['id'])) as Record<string, unknown>[]
          return {
            no: Number(g['no']),
            timing: {
              requestedSec: Number(g['requested_sec']),
              frames: Number(g['frames']),
              actualSec: Number(g['actual_sec']),
              contentSec: Number(g['content_sec'])
            },
            shots: shots.map((s) => ({
              id: String(s['id']),
              segmentNo: Number(g['no']),
              no: Number(s['no']),
              durSec: Number(s['dur_sec']),
              size: (s['size'] as string | null) ?? null,
              camera: (s['camera'] as string | null) ?? null,
              visual: String(s['visual']),
              line: (s['line'] as string | null) ?? null,
              speaker: (s['speaker'] as string | null) ?? null,
              sound: (s['sound'] as string | null) ?? null
            }))
          }
        })
      }
    },

    validate({ projectPath }) {
      const view = this.get({ projectPath })
      const db = deps.getDb(projectPath)
      let dialogue: { speaker: string; text: string }[] | undefined
      if (db) {
        const row = db.prepare('SELECT structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as
          | { structured: string }
          | undefined
        if (row) {
          const structured = ScriptStructuredSchema.parse(JSON.parse(row.structured))
          dialogue = structured.extraction?.dialogue.map((d) => ({ speaker: d.speaker, text: d.text }))
        }
      }
      const result = validateStoryboard({
        segments: view.segments.map((g) => ({
          no: g.no,
          requestedSec: g.timing.requestedSec,
          frames: g.timing.frames,
          actualSec: g.timing.actualSec,
          contentSec: g.timing.contentSec,
          shots: g.shots.map((s) => ({
            no: s.no,
            durSec: s.durSec,
            visual: s.visual,
            line: s.line,
            speaker: s.speaker,
            camera: s.camera
          }))
        })),
        dialogue
      })
      writeFileSync(join(projectPath, '剧本', '校验报告.json'), JSON.stringify(result, null, 2), 'utf-8')
      commitAll(projectPath, `[③分镜] 校验: ${result.errors} error / ${result.warnings} warn`)
      return result
    },

    save({ projectPath, shots }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const projectRow = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!projectRow) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
      if (shots.length === 0) throw appError('validate', 'VALIDATION', '分镜不能为空')

      const plan = planSegments(shots.map((s, i) => ({ id: `shot-${i + 1}`, durSec: s.durSec })))
      if (!plan.ok) throw appError('validate', 'VALIDATION', plan.message)
      const byId = new Map<string, ShotDraft>(shots.map((s, i) => [`shot-${i + 1}`, s]))

      db.exec('BEGIN')
      try {
        db.prepare('DELETE FROM shot WHERE segment_id IN (SELECT id FROM segment WHERE project_id = ?)').run(projectRow.id)
        db.prepare('DELETE FROM segment WHERE project_id = ?').run(projectRow.id)
        for (const seg of plan.segments) {
          const segId = randomUUID()
          db.prepare(
            `INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0)`
          ).run(
            segId,
            projectRow.id,
            seg.index,
            seg.timing.requestedSec,
            seg.timing.frames,
            seg.timing.actualSec,
            seg.timing.leadInSec,
            seg.timing.tailOutSec,
            seg.timing.contentSec,
            null,
            JSON.stringify([])
          )
          seg.shots.forEach((s, k) => {
            const d = byId.get(s.id)
            if (!d) throw new Error(`内部错误：找不到镜头 ${s.id}`)
            db.prepare(
              'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(randomUUID(), segId, k + 1, s.durSec, d.size ?? null, d.camera ?? null, d.visual, d.line ?? null, d.speaker ?? null, d.sound ?? null)
          })
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }

      writeFileSync(join(projectPath, '剧本', '分镜.json'), JSON.stringify({ segments: plan.segments.length, shots }, null, 2), 'utf-8')
      commitAll(projectPath, `[③分镜] 编辑: ${plan.segments.length} 段 / ${shots.length} 镜`)
      return { segments: plan.segments.length, shots: shots.length, totalSec: plan.totalSec, notes: [] }
    },

    async generate({ projectPath, llm, mode, sceneFrom, sceneTo }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db
        .prepare('SELECT id, project_id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1')
        .get() as { id: string; project_id: string; structured: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '还没有导入剧本')
      const structured = ScriptStructuredSchema.parse(JSON.parse(row.structured))
      const extraction = structured.extraction
      if (!extraction) throw appError('validate', 'VALIDATION', '请先做“结构化抽取”，再生成分镜')

      const hint =
        mode === 'batch'
          ? `只处理第 ${sceneFrom ?? 1} 到第 ${sceneTo ?? sceneFrom ?? 1} 场，其余场景不要出现在这次输出里`
          : undefined
      const result = await llm.completeJson(buildStoryboardRequest(extraction, hint), parseStoryboard)
      if (!result.ok) throw result.error

      let shots = result.data.shots
      if (mode === 'batch') {
        const from = sceneFrom ?? 1
        const to = sceneTo ?? from
        shots = shots.filter((s) => s.sceneIndex >= from && s.sceneIndex <= to)
        if (shots.length === 0) throw appError('validate', 'VALIDATION', `第 ${from}–${to} 场没有生成任何镜头`)
      }

      const plan = planSegments(shots.map((s, i) => ({ id: `shot-${i + 1}`, durSec: s.durSec })))
      if (!plan.ok) {
        throw appError('validate', 'VALIDATION', `${plan.message}${plan.shotId ? `（${plan.shotId}）` : ''}`)
      }

      const byId = new Map<string, ShotDraft>(shots.map((s, i) => [`shot-${i + 1}`, s]))
      const payload: { segments: unknown[] } = { segments: [] }
      const offset = mode === 'batch' ? 1000 : 0

      db.exec('BEGIN')
      try {
        db.prepare('DELETE FROM shot WHERE segment_id IN (SELECT id FROM segment WHERE project_id = ?)').run(
          row.project_id
        )
        db.prepare('DELETE FROM segment WHERE project_id = ?').run(row.project_id)

        for (const seg of plan.segments) {
          const segId = randomUUID()
          db.prepare(
            `INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0)`
          ).run(
            segId,
            row.project_id,
            seg.index + offset,
            seg.timing.requestedSec,
            seg.timing.frames,
            seg.timing.actualSec,
            seg.timing.leadInSec,
            seg.timing.tailOutSec,
            seg.timing.contentSec,
            null,
            JSON.stringify([])
          )

          const segShots: unknown[] = []
          seg.shots.forEach((s, k) => {
            const draft = byId.get(s.id)
            if (!draft) throw new Error(`内部错误：找不到镜头 ${s.id}`)
            db.prepare(
              'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(
              randomUUID(),
              segId,
              k + 1,
              s.durSec,
              draft.size ?? null,
              draft.camera ?? null,
              draft.visual,
              draft.line ?? null,
              draft.speaker ?? null,
              draft.sound ?? null
            )
            segShots.push(draft)
          })
          payload.segments.push({ no: seg.index + offset, timing: seg.timing, shots: segShots })
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }

      writeFileSync(join(projectPath, '剧本', '分镜.json'), JSON.stringify(payload, null, 2), 'utf-8')
      commitAll(
        projectPath,
        `[③分镜] 生成: ${mode === 'batch' ? `第${sceneFrom ?? 1}–${sceneTo ?? sceneFrom ?? 1}场` : '全片'}，${plan.segments.length} 段 / ${shots.length} 镜`
      )
      return {
        segments: plan.segments.length,
        shots: shots.length,
        totalSec: plan.totalSec,
        notes: result.data.notes
      }
    }
  }
}
