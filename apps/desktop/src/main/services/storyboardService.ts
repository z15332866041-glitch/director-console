import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { PENDING_SCENE, appError, ScriptStructuredSchema, genreOrDefault } from '@dc/contracts'
import type { ShotDraft } from '@dc/contracts'
import { planSegments, validateStoryboard } from '@dc/core'
import type { Issue } from '@dc/core'
import { buildGenreEvalRequest, buildStoryboardRequest, parseGenreEval, parseStoryboard } from './storyboardPrompt'
import { commitAll, tag } from './workspaceService'
import { currentProjectId, episodeFileTag, resolveEpisode } from './episodeService'
import { boardEnabledShotIds, planShotTiming } from './segmentShots'
import type { ShotRow } from './segmentShots'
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
  /** 台词分类：dialogue 开口对白 / vo 旁白 / inner 心声 / action 动作 */
  lineKind: string | null
  sound: string | null
  /** 该镜所属剧本场次（1 起）；旧数据没有该列时为 null */
  sceneIndex: number | null
  /** true = 已开启分镜图，本镜从整段生成中剥离 */
  boardEnabled: boolean
}

export interface StoryboardView {
  segments: {
    no: number
    scene: string | null
    status: string
    version: number
    genre: string
    timing: { requestedSec: number; frames: number; actualSec: number; contentSec: number }
    /** 本段被分镜图剥离的镜头数 */
    strippedShots: number
    /** true = 本段所有镜头都已改为分镜图单独生成（整段不可再生成） */
    allShotsStripped: boolean
    shots: StoryboardShotRow[]
  }[]
}

export interface StoryboardService {
  get(input: { projectPath: string; episodeId?: string }): StoryboardView
  save(input: { projectPath: string; shots: ShotDraft[]; episodeId?: string }): StoryboardResult
  validate(input: { projectPath: string; episodeId?: string }): { issues: Issue[]; errors: number; warnings: number }
  lock(input: { projectPath: string; episodeId?: string }): { version: number; warnings: number; issues: Issue[] }
  generate(input: {
    projectPath: string
    llm: LlmLike
    mode: 'all' | 'batch'
    sceneFrom?: number
    sceneTo?: number
    episodeId?: string
  }): Promise<StoryboardResult>
}

export function createStoryboardService(deps: { getDb: (path: string) => DatabaseSync | null }): StoryboardService {
  /** 段场景字段只在分镜时能确定：取该集第一镜的 sceneIndex 对应剧本场景名。 */
  function sceneNames(db: DatabaseSync, episodeId: string): string[] {
    const row = db
      .prepare(
        'SELECT structured FROM script_doc WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL ORDER BY rowid DESC LIMIT 1'
      )
      .get(episodeId) as { structured: string } | undefined
    if (!row?.structured) return []
    try {
      return (ScriptStructuredSchema.parse(JSON.parse(row.structured)).extraction?.scenes ?? []).map((s) => s.name)
    } catch {
      return []
    }
  }

  /**
   * 每个镜头都必须有场景：优先 shot.sceneIndex 对应剧本场景；
   * 该镜头填错/缺失时借用相邻镜头的场景；整段都确认不了才落「待确认场景」。
   */
  function resolveSceneNames(drafts: ShotDraft[], names: string[]): string[] {
    const out = drafts.map((draft) => {
      const index = Number(draft.sceneIndex)
      if (!Number.isInteger(index) || index < 1) return null
      return names[index - 1]?.trim() || null
    })
    for (let i = 1; i < out.length; i++) {
      if (!out[i] && out[i - 1]) out[i] = out[i - 1]!
    }
    for (let i = out.length - 2; i >= 0; i--) {
      if (!out[i] && out[i + 1]) out[i] = out[i + 1]!
    }
    return out.map((name) => name ?? PENDING_SCENE)
  }

  function sceneByShotId(drafts: ShotDraft[], names: string[]): Map<string, string> {
    const resolved = resolveSceneNames(drafts, names)
    return new Map(drafts.map((_, i) => [`shot-${i + 1}`, resolved[i]!]))
  }

  function segmentScene(map: Map<string, string>, shotId: string | undefined): string {
    return (shotId ? map.get(shotId) : undefined) ?? PENDING_SCENE
  }

  function pendingSceneNote(nos: number[]): string[] {
    return nos.length
      ? [`第 ${nos.join('、')} 段场景未确认，已标为「${PENDING_SCENE}」；请到剧本/分镜页确认场景后再生成`]
      : []
  }

  /**
   * 分镜生成完成后，用 LLM 一次性评估本集所有段的剧情类型（文戏/武戏）并落库。
   * 评估失败不阻断出分镜：全部按文戏保留，提示词页仍可手动切换。
   * 只评估本集：跨集段号会重复，按 project_id + no 更新会串集。
   */
  async function classifyGenres(
    db: DatabaseSync,
    episodeId: string,
    llm: LlmLike
  ): Promise<{ applied: number; action: number; note: string }> {
    const segs = db.prepare('SELECT id, no, scene FROM segment WHERE episode_id = ? ORDER BY no').all(episodeId) as {
      id: string
      no: number
      scene: string | null
    }[]
    if (segs.length === 0) return { applied: 0, action: 0, note: '' }
    const shotStmt = db.prepare('SELECT visual, speaker, line FROM shot WHERE segment_id = ? ORDER BY no')
    const payload = segs.map((seg) => ({
      no: seg.no,
      scene: seg.scene,
      shots: shotStmt.all(seg.id) as { visual: string; speaker: string | null; line: string | null }[]
    }))

    try {
      const result = await llm.completeJson(buildGenreEvalRequest(payload), parseGenreEval)
      if (!result.ok) {
        return { applied: 0, action: 0, note: '剧情类型评估失败，全部先按文戏；可在提示词页手动切换。' }
      }
      const byNo = new Map(result.data.genres.map((g) => [g.no, g.genre]))
      let applied = 0
      let action = 0
      const update = db.prepare('UPDATE segment SET genre = ? WHERE id = ?')
      for (const seg of segs) {
        const genre = byNo.get(seg.no)
        if (!genre) continue
        update.run(genre, seg.id)
        applied++
        if (genre === 'action') action++
      }
      if (applied === 0) {
        return { applied, action, note: '剧情类型评估没返回有效段号，全部先按文戏。' }
      }
      return {
        applied,
        action,
        note: `剧情类型已评估：武戏 ${action} 段 / 文戏 ${applied - action} 段（可在提示词页手动切换）。`
      }
    } catch {
      return { applied: 0, action: 0, note: '剧情类型评估失败，全部先按文戏；可在提示词页手动切换。' }
    }
  }

  return {
    get({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return { segments: [] }
      const episode = resolveEpisode(db, episodeId)
      const segs = episode
        ? (db
            .prepare('SELECT * FROM segment WHERE (episode_id = ? OR episode_id IS NULL) ORDER BY no')
            .all(episode.id) as Record<string, unknown>[])
        : []
      const projectId = currentProjectId(db) ?? ''
      const boardEnabled = boardEnabledShotIds(db, projectId)
      return {
        segments: segs.map((g) => {
          const shots = db
            .prepare('SELECT * FROM shot WHERE segment_id = ? ORDER BY no')
            .all(String(g['id'])) as Record<string, unknown>[]
          // 分镜图剥离后，段时长按剩余镜头重算；全部剥离时保留原值供分镜页展示，
          // 生成入口会单独拒绝并提示用「生成分镜镜头」。
          const plan = planShotTiming(shots as unknown as ShotRow[], boardEnabled)
          const timing = plan.timing
          return {
            no: Number(g['no']),
            scene: (g['scene'] as string | null) ?? null,
            status: String(g['status']),
            version: Number(g['current_version']),
            genre: genreOrDefault(g['genre']),
            timing: {
              requestedSec: timing ? timing.requestedSec : Number(g['requested_sec']),
              frames: timing ? timing.frames : Number(g['frames']),
              actualSec: timing ? timing.actualSec : Number(g['actual_sec']),
              contentSec: timing ? timing.contentSec : Number(g['content_sec'])
            },
            strippedShots: plan.excluded,
            allShotsStripped: plan.total > 0 && plan.remaining === 0,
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
              lineKind: (s['line_kind'] as string | null) ?? null,
              sound: (s['sound'] as string | null) ?? null,
              sceneIndex: s['scene_index'] === null || s['scene_index'] === undefined ? null : Number(s['scene_index']),
              boardEnabled: boardEnabled.has(String(s['id']))
            }))
          }
        })
      }
    },

    validate({ projectPath, episodeId }) {
      const view = this.get({ projectPath, episodeId })
      const db = deps.getDb(projectPath)
      const episode = db ? resolveEpisode(db, episodeId) : null
      let dialogue: { speaker: string; text: string }[] | undefined
      if (db && episode) {
        const row = db
          .prepare(
            'SELECT structured FROM script_doc WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL ORDER BY rowid DESC LIMIT 1'
          )
          .get(episode.id) as { structured: string } | undefined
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
      const fileTag = db && episode ? episodeFileTag(db, episode) : null
      const reportFile = fileTag
        ? join(projectPath, '剧本', '集', `${fileTag}-校验报告.json`)
        : join(projectPath, '剧本', '校验报告.json')
      writeFileSync(reportFile, JSON.stringify(result, null, 2), 'utf-8')
      commitAll(
        projectPath,
        `[③分镜] 校验: 第 ${episode?.no ?? 1} 集 ${result.errors} error / ${result.warnings} warn`
      )
      return result
    },

    lock({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const projectRow = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!projectRow) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
      const episode = resolveEpisode(db, episodeId)
      if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')

      const checked = this.validate({ projectPath, episodeId: episode.id })
      if (checked.errors > 0) {
        const first = checked.issues.filter((i) => i.level === 'error').slice(0, 3)
        throw appError(
          'validate',
          'VALIDATION',
          `分镜有 ${checked.errors} 个 error，先修完再锁版：${first.map((i) => i.message).join('；')}`
        )
      }

      // 版本号仍按项目递增（同一部剧的锁版快照文件名不能撞）
      const maxRow = db
        .prepare('SELECT MAX(current_version) AS v FROM segment WHERE project_id = ?')
        .get(projectRow.id) as { v: number | null }
      const version = (maxRow.v ?? 0) + 1
      const view = this.get({ projectPath, episodeId: episode.id })

      db.exec('BEGIN')
      try {
        db.prepare("UPDATE segment SET status = 'locked', current_version = ? WHERE episode_id = ?").run(
          version,
          episode.id
        )
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }

      const snapshot = { version, episodeNo: episode.no, lockedAt: new Date().toISOString(), warnings: checked.warnings, issues: checked.issues, segments: view.segments }
      const tagName = episodeFileTag(db, episode)
      const lockFile = tagName ? join(projectPath, '剧本', '集', `${tagName}-分镜.v${version}.json`) : join(projectPath, '剧本', `分镜.v${version}.json`)
      writeFileSync(lockFile, JSON.stringify(snapshot, null, 2), 'utf-8')
      commitAll(projectPath, `[③分镜] 锁版 v${version}（第 ${episode.no} 集，warn ${checked.warnings}）`)
      try {
        tag(projectPath, `分镜-v${version}`)
      } catch {
        // 无 Git 时锁版仍有效
      }
      return { version, warnings: checked.warnings, issues: checked.issues }
    },

    save({ projectPath, shots, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const projectRow = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!projectRow) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
      const episode = resolveEpisode(db, episodeId)
      if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')
      if (shots.length === 0) throw appError('validate', 'VALIDATION', '分镜不能为空')
      const locked = db
        .prepare("SELECT COUNT(*) AS c FROM segment WHERE episode_id = ? AND status = 'locked'")
        .get(episode.id) as { c: number }
      if (locked.c > 0) throw appError('validate', 'VALIDATION', '分镜已锁版，不能再改；请新建版本')

      const plan = planSegments(shots.map((s, i) => ({ id: `shot-${i + 1}`, durSec: s.durSec })))
      if (!plan.ok) throw appError('validate', 'VALIDATION', plan.message)
      const byId = new Map<string, ShotDraft>(shots.map((s, i) => [`shot-${i + 1}`, s]))
      const scenes = sceneNames(db, episode.id)
      const sceneMap = sceneByShotId(shots, scenes)
      const pendingNos: number[] = []

      db.exec('BEGIN')
      try {
        // 只替换本集分镜：多集共用一份 segment 表，按 project_id 删会把别的集一起清掉
        db.prepare('DELETE FROM shot WHERE segment_id IN (SELECT id FROM segment WHERE episode_id = ?)').run(episode.id)
        db.prepare('DELETE FROM segment WHERE episode_id = ?').run(episode.id)
        for (const seg of plan.segments) {
          const segId = randomUUID()
          db.prepare(
            `INSERT INTO segment (id, project_id, episode_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0)`
          ).run(
            segId,
            projectRow.id,
            episode.id,
            seg.index,
            seg.timing.requestedSec,
            seg.timing.frames,
            seg.timing.actualSec,
            seg.timing.leadInSec,
            seg.timing.tailOutSec,
            seg.timing.contentSec,
            (() => {
              const scene = segmentScene(sceneMap, seg.shots[0]?.id)
              if (scene === PENDING_SCENE) pendingNos.push(seg.index)
              return scene
            })(),
            JSON.stringify([])
          )
          seg.shots.forEach((s, k) => {
            const d = byId.get(s.id)
            if (!d) throw new Error(`内部错误：找不到镜头 ${s.id}`)
            db.prepare(
              'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound, scene_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(
              randomUUID(),
              segId,
              k + 1,
              s.durSec,
              d.size ?? null,
              d.camera ?? null,
              d.visual,
              d.line ?? null,
              d.speaker ?? null,
              d.kind ?? null,
              d.sound ?? null,
              d.sceneIndex ?? null
            )
          })
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }

      const fileTag = episodeFileTag(db, episode)
      const boardFile = fileTag
        ? join(projectPath, '剧本', '集', `${fileTag}-分镜.json`)
        : join(projectPath, '剧本', '分镜.json')
      writeFileSync(boardFile, JSON.stringify({ episodeNo: episode.no, segments: plan.segments.length, shots }, null, 2), 'utf-8')
      commitAll(projectPath, `[③分镜] 编辑: 第 ${episode.no} 集 ${plan.segments.length} 段 / ${shots.length} 镜`)
      return { segments: plan.segments.length, shots: shots.length, totalSec: plan.totalSec, notes: pendingSceneNote(pendingNos) }
    },

    async generate({ projectPath, llm, mode, sceneFrom, sceneTo, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const episode = resolveEpisode(db, episodeId)
      if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')
      const row = db
        .prepare(
          'SELECT id, project_id, structured FROM script_doc WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL ORDER BY rowid DESC LIMIT 1'
        )
        .get(episode.id) as { id: string; project_id: string; structured: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '该集还没有导入剧本')
      const structured = ScriptStructuredSchema.parse(JSON.parse(row.structured))
      const extraction = structured.extraction
      if (!extraction) throw appError('validate', 'VALIDATION', '请先做“结构化抽取”，再生成分镜')
      const lockedRow = db
        .prepare("SELECT COUNT(*) AS c FROM segment WHERE episode_id = ? AND status = 'locked'")
        .get(episode.id) as { c: number }
      if (lockedRow.c > 0) throw appError('validate', 'VALIDATION', '分镜已锁版，重新生成会覆盖版本；请先新建项目版本')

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
      const scenes = sceneNames(db, episode.id)
      const sceneMap = sceneByShotId(shots, scenes)
      const pendingNos: number[] = []
      const payload: { segments: unknown[] } = { segments: [] }
      const offset = mode === 'batch' ? 1000 : 0

      db.exec('BEGIN')
      try {
        // 只替换本集分镜：跨集段号相同，按 project_id 删会清掉别的集
        db.prepare('DELETE FROM shot WHERE segment_id IN (SELECT id FROM segment WHERE episode_id = ?)').run(episode.id)
        db.prepare('DELETE FROM segment WHERE episode_id = ?').run(episode.id)

        for (const seg of plan.segments) {
          const segId = randomUUID()
          db.prepare(
            `INSERT INTO segment (id, project_id, episode_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0)`
          ).run(
            segId,
            row.project_id,
            episode.id,
            seg.index + offset,
            seg.timing.requestedSec,
            seg.timing.frames,
            seg.timing.actualSec,
            seg.timing.leadInSec,
            seg.timing.tailOutSec,
            seg.timing.contentSec,
            (() => {
              const scene = segmentScene(sceneMap, seg.shots[0]?.id)
              if (scene === PENDING_SCENE) pendingNos.push(seg.index + offset)
              return scene
            })(),
            JSON.stringify([])
          )

          const segShots: unknown[] = []
          seg.shots.forEach((s, k) => {
            const draft = byId.get(s.id)
            if (!draft) throw new Error(`内部错误：找不到镜头 ${s.id}`)
            db.prepare(
              'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound, scene_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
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
              draft.kind ?? null,
              draft.sound ?? null,
              draft.sceneIndex ?? null
            )
            segShots.push(draft)
          })
          payload.segments.push({
            no: seg.index + offset,
            scene: segmentScene(sceneMap, seg.shots[0]?.id),
            timing: seg.timing,
            shots: segShots
          })
        }
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }

      // 生成完成后一次性用 LLM 判文戏/武戏；失败只降级成 drama，不影响分镜
      const genres = await classifyGenres(db, episode.id, llm)
      const genreByNo = new Map(
        (db.prepare('SELECT no, genre FROM segment WHERE episode_id = ?').all(episode.id) as {
          no: number
          genre: string | null
        }[]).map((r) => [Number(r.no), genreOrDefault(r.genre)])
      )
      for (const seg of payload.segments as { no: number; genre?: string }[]) {
        seg.genre = genreByNo.get(seg.no) ?? 'drama'
      }

      const fileTag = episodeFileTag(db, episode)
      const boardFile = fileTag
        ? join(projectPath, '剧本', '集', `${fileTag}-分镜.json`)
        : join(projectPath, '剧本', '分镜.json')
      writeFileSync(boardFile, JSON.stringify({ episodeNo: episode.no, ...payload }, null, 2), 'utf-8')
      commitAll(
        projectPath,
        `[③分镜] 生成: 第 ${episode.no} 集 ${mode === 'batch' ? `第${sceneFrom ?? 1}–${sceneTo ?? sceneFrom ?? 1}场` : '全片'}，${plan.segments.length} 段 / ${shots.length} 镜`
      )
      return {
        segments: plan.segments.length,
        shots: shots.length,
        totalSec: plan.totalSec,
        notes: [...result.data.notes, ...pendingSceneNote(pendingNos), ...(genres.note ? [genres.note] : [])]
      }
    }
  }
}
