import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_EPISODE_DURATION_PRESET,
  EPISODE_DURATION_PRESET_SPECS,
  PENDING_SCENE,
  appError,
  episodeDurationPresetOrDefault,
  ScriptStructuredSchema,
  genreOrDefault
} from '@dc/contracts'
import type { EpisodeDurationPreset, ShotDraft } from '@dc/contracts'
import { contentSecFor, MAX_REQUEST_SEC, planSegments, validateStoryboard } from '@dc/core'
import type { Issue } from '@dc/core'
import {
  buildGenreEvalRequest,
  buildStoryboardCompressRequest,
  buildStoryboardRequest,
  parseGenreEval,
  parseStoryboard
} from './storyboardPrompt'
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
    /** 短剧单集目标时长档位：60s / 120_180s / unlimited；不传则沿用抽取结果里的设定 */
    durationPreset?: EpisodeDurationPreset
  }): Promise<StoryboardResult>
}

/** 从原剧本正文里识别显式声明的总时长（如「总时长 **12.30 秒**」）。 */
function declaredTotalSec(raw: string | null | undefined): number | null {
  if (!raw) return null
  const m = /总时长\s*[*_：:约]?\s*(\d+(?:\.\d+)?)\s*[*_]?\s*(?:秒|s\b)/i.exec(raw)
  if (!m) return null
  const value = Number(m[1])
  return Number.isFinite(value) && value > 0 ? value : null
}

/**
 * 单段紧凑兜底：当原剧本明显在 1 段（≤14.08s）内可演完（原剧本显式声明总时长 ≤14.5s，
 * 或信息流短口播总字数 ≤70 字），但 LLM 仍轻微高估时长导致即将拆成 2 段时，按比例收紧到单段容量内，
 * 避免 13s 视频浪费资源硬拆成两段。
 */
function fitSingleSegmentIfNeeded(
  shots: ShotDraft[],
  paceMode: 'drama' | 'infoflow' | undefined,
  rawScript: string | undefined
): { shots: ShotDraft[]; note: string | null } {
  if (shots.length === 0 || shots.length > 12) return { shots, note: null }
  const capacity = contentSecFor(MAX_REQUEST_SEC)
  const sum = shots.reduce((acc, s) => acc + s.durSec, 0)
  if (sum <= capacity + 1e-6) return { shots, note: null }

  const declared = declaredTotalSec(rawScript)
  const dialogueChars = shots.reduce((acc, s) => acc + (s.line ?? '').replace(/\s+/g, '').length, 0)
  const shouldFitDeclared = declared !== null && declared <= 14.5 && sum <= 26
  const shouldFitInfoflow = paceMode === 'infoflow' && dialogueChars <= 75 && sum <= 20
  if (!shouldFitDeclared && !shouldFitInfoflow) return { shots, note: null }

  const target = Math.min(capacity - 0.08, declared !== null && declared <= capacity ? declared : 13.8)
  if (target < shots.length * 1.0) return { shots, note: null }

  const ratio = target / sum
  const scaled = shots.map((s) => ({
    ...s,
    durSec: Math.max(1.0, Math.round(s.durSec * ratio * 10) / 10)
  }))
  // 舍入后若仍略微超出容量，从最长镜扣回 0.1s 步长
  let scaledSum = Math.round(scaled.reduce((acc, s) => acc + s.durSec, 0) * 10) / 10
  while (scaledSum > capacity - 0.01) {
    let widest = -1
    for (let i = 0; i < scaled.length; i++) {
      if (scaled[i]!.durSec > 1.0 && (widest < 0 || scaled[i]!.durSec > scaled[widest]!.durSec)) widest = i
    }
    if (widest < 0) break
    scaled[widest]!.durSec = Math.round((scaled[widest]!.durSec - 0.1) * 10) / 10
    scaledSum = Math.round(scaled.reduce((acc, s) => acc + s.durSec, 0) * 10) / 10
  }
  return {
    shots: scaled,
    note: `总时长从 ${sum.toFixed(1)}s 收紧至 ${scaledSum.toFixed(1)}s，保持 1 段完整生成不拆两段。`
  }
}

/** 统计镜头列表的时长、内心戏与单镜注水指标，用于判定是否触发自动精剪压缩。 */
function dramaPacingStats(shots: ShotDraft[]): {
  totalSec: number
  innerCount: number
  maxInnerStreak: number
  paddedShots: number
} {
  let totalSec = 0
  let innerCount = 0
  let streak = 0
  let maxInnerStreak = 0
  let paddedShots = 0
  for (const s of shots) {
    const dur = Math.max(0, s.durSec)
    totalSec += dur
    const lineChars = (s.line ?? '').replace(/[\s，。！？、；：""''（）()《》…—\-.,!?;:'"]/g, '').length
    // 短剧单镜注水判定：有短台词（1–23 字）却拉长到 ≥8s；纯无台词情绪空镜放宽到 ≥10s 才计入，不误伤 2–9s 情绪空镜/动作长镜
    if ((lineChars > 0 && lineChars < 24 && dur >= 8) || (lineChars === 0 && dur >= 10)) paddedShots++
    if (s.kind === 'inner') {
      innerCount++
      streak++
      if (streak > maxInnerStreak) maxInnerStreak = streak
    } else {
      streak = 0
    }
  }
  return { totalSec: Math.round(totalSec * 10) / 10, innerCount, maxInnerStreak, paddedShots }
}

/** 诊断短剧初版分镜是否明显超时、内心戏堆叠或单镜注水过长，返回需要压缩的原因列表。 */
function diagnoseDramaPacingForCompress(shots: ShotDraft[], durationPreset: EpisodeDurationPreset): string[] {
  if (shots.length === 0) return []
  const spec = EPISODE_DURATION_PRESET_SPECS[durationPreset]
  const stats = dramaPacingStats(shots)
  const reasons: string[] = []
  if (spec.compressTriggerSec !== null && stats.totalSec > spec.compressTriggerSec) {
    reasons.push(
      `总时长 ${stats.totalSec.toFixed(1)}s 超出「${spec.label}」上限 ${spec.maxSec}s（约多出 ${(
        stats.totalSec - (spec.maxSec ?? spec.compressTriggerSec)
      ).toFixed(1)}s）`
    )
  }
  if (stats.paddedShots >= 3) {
    reasons.push(
      `有 ${stats.paddedShots} 个镜头单镜拉长到 8–13 秒但台词极少（明显注水拖节奏），请按 2–5.5 秒自然紧凑节奏收紧单镜时长，绝不为了凑秒数注水`
    )
  }
  if (stats.maxInnerStreak >= 3) {
    reasons.push(`存在连续 ${stats.maxInnerStreak} 镜纯单人内心戏（站桩拖节奏）`)
  }
  if (stats.innerCount >= 4 && stats.innerCount / shots.length > 0.3) {
    reasons.push(
      `内心戏镜头占比高达 ${Math.round((stats.innerCount / shots.length) * 100)}%（${stats.innerCount}/${shots.length} 镜），需把非核心内心戏外化为可见动作`
    )
  }
  return reasons
}

/** 清空本集旧分镜及关联子表，避免重出分镜或保存修改时触发 segment 外键约束失败。 */
function clearEpisodeSegments(db: DatabaseSync, episodeId: string): void {
  const segSub = 'SELECT id FROM segment WHERE episode_id = ?'
  for (const table of ['shot_board', 'qc_finding', 'approval', 'generation', 'prompt_rev', 'shot']) {
    try {
      db.prepare(`DELETE FROM ${table} WHERE segment_id IN (${segSub})`).run(episodeId)
    } catch {
      /* 兼容旧测试库中尚未建出的可选表 */
    }
  }
  db.prepare('DELETE FROM segment WHERE episode_id = ?').run(episodeId)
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
      let paceMode: 'drama' | 'infoflow' | undefined
      let durationWarnOverSec: number | null | undefined
      let allowDialogueTrim = false
      if (db && episode) {
        const row = db
          .prepare(
            'SELECT structured FROM script_doc WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL ORDER BY rowid DESC LIMIT 1'
          )
          .get(episode.id) as { structured: string } | undefined
        if (row) {
          const structured = ScriptStructuredSchema.parse(JSON.parse(row.structured))
          const extraction = structured.extraction
          dialogue = extraction?.dialogue.map((d) => ({ speaker: d.speaker, text: d.text }))
          if (extraction) {
            paceMode = extraction.paceMode ?? 'drama'
            const preset = episodeDurationPresetOrDefault(extraction.durationPreset ?? DEFAULT_EPISODE_DURATION_PRESET)
            durationWarnOverSec = paceMode === 'drama' ? EPISODE_DURATION_PRESET_SPECS[preset].warnOverSec : null
            allowDialogueTrim = paceMode === 'drama' && extraction.docType !== 'shotlist'
          }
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
            lineKind: s.lineKind,
            size: s.size,
            camera: s.camera
          }))
        })),
        dialogue,
        paceMode,
        durationWarnOverSec,
        allowDialogueTrim
      })
      const fileTag = db && episode ? episodeFileTag(db, episode) : null
      const reportFile = fileTag
        ? join(projectPath, '剧本', '集', `${fileTag}-校验报告.json`)
        : join(projectPath, '剧本', '校验报告.json')
      writeFileSync(reportFile, JSON.stringify(result, null, 2), 'utf-8')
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
        // 只替换本集分镜及其子表：多集共用一份 segment 表，按 episode_id 清理避免外键失败
        clearEpisodeSegments(db, episode.id)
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
      return { segments: plan.segments.length, shots: shots.length, totalSec: plan.totalSec, notes: pendingSceneNote(pendingNos) }
    },

    async generate({ projectPath, llm, mode, sceneFrom, sceneTo, episodeId, durationPreset }) {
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

      const paceMode = extraction.paceMode ?? 'drama'
      const resolvedDuration = episodeDurationPresetOrDefault(
        durationPreset ?? extraction.durationPreset ?? DEFAULT_EPISODE_DURATION_PRESET
      )
      // 用户在分镜页切换了单集时长档位时，同步记录到剧本抽取元数据，保证校验与下次打开沿用同一档位
      if (paceMode === 'drama' && durationPreset && extraction.durationPreset !== resolvedDuration) {
        const updatedStructured = {
          ...structured,
          extraction: { ...extraction, durationPreset: resolvedDuration }
        }
        db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(updatedStructured), row.id)
      }

      const hint =
        mode === 'batch'
          ? `只处理第 ${sceneFrom ?? 1} 到第 ${sceneTo ?? sceneFrom ?? 1} 场，其余场景不要出现在这次输出里`
          : undefined
      const scriptText = structured.raw?.trim() || undefined
      const result = await llm.completeJson(
        buildStoryboardRequest(extraction, hint, scriptText, resolvedDuration),
        parseStoryboard
      )
      if (!result.ok) throw result.error

      let shots = result.data.shots
      const extraNotes: string[] = []
      if (mode === 'batch') {
        const from = sceneFrom ?? 1
        const to = sceneTo ?? from
        shots = shots.filter((s) => s.sceneIndex >= from && s.sceneIndex <= to)
        if (shots.length === 0) throw appError('validate', 'VALIDATION', `第 ${from}–${to} 场没有生成任何镜头`)
      }

      // 短剧全片模式自动精剪压缩兜底：面对长剧本若首轮仍超时或内心戏堆叠，自动做 1 轮 AI 精剪压缩
      if (mode === 'all' && paceMode === 'drama' && extraction.docType !== 'shotlist') {
        const compressReasons = diagnoseDramaPacingForCompress(shots, resolvedDuration)
        if (compressReasons.length > 0) {
          const beforeStats = dramaPacingStats(shots)
          try {
            const compressed = await llm.completeJson(
              buildStoryboardCompressRequest({
                extraction,
                shots,
                durationPreset: resolvedDuration,
                reasons: compressReasons
              }),
              parseStoryboard
            )
            if (compressed.ok && compressed.data.shots.length > 0) {
              const candidate = compressed.data.shots
              const checkPlan = planSegments(candidate.map((s, i) => ({ id: `shot-${i + 1}`, durSec: s.durSec })))
              const afterStats = dramaPacingStats(candidate)
              const improved =
                checkPlan.ok &&
                (afterStats.totalSec < beforeStats.totalSec - 1 ||
                  afterStats.innerCount < beforeStats.innerCount ||
                  afterStats.maxInnerStreak < beforeStats.maxInnerStreak ||
                  afterStats.paddedShots < beforeStats.paddedShots)
              if (improved) {
                shots = candidate
                extraNotes.push(
                  `自动精剪压缩：初版 ${beforeStats.totalSec.toFixed(1)}s（内心戏 ${beforeStats.innerCount} 镜）→ 已精简至 ${afterStats.totalSec.toFixed(1)}s（${candidate.length} 镜，核心内心戏 ${afterStats.innerCount} 镜）。`
                )
                for (const n of compressed.data.notes.slice(0, 2)) extraNotes.push(n)
              } else {
                extraNotes.push('已尝试自动精剪压缩，但压缩稿未优于初版，已保留初版分镜。')
              }
            } else {
              extraNotes.push('自动精剪压缩调用失败，已保留初版分镜，可手动精简或先用「AI 精炼分集」拆集。')
            }
          } catch {
            extraNotes.push('自动精剪压缩异常，已保留初版分镜，可手动精简或先用「AI 精炼分集」拆集。')
          }
          const finalStats = dramaPacingStats(shots)
          const spec = EPISODE_DURATION_PRESET_SPECS[resolvedDuration]
          if (spec.warnOverSec !== null && finalStats.totalSec > spec.warnOverSec) {
            extraNotes.push(
              `压缩后仍有 ${finalStats.totalSec.toFixed(1)}s（超出「${spec.label}」上限 ${spec.maxSec}s），说明本集有效剧情量偏大，建议回剧本页点「AI 精炼分集」拆成多集再生成。`
            )
          }
        }
      }

      const fitted = fitSingleSegmentIfNeeded(shots, extraction.paceMode, scriptText)
      shots = fitted.shots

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
        // 只替换本集分镜及其关联子表，避免已生成提示词/任务后重出分镜触发外键约束失败
        clearEpisodeSegments(db, episode.id)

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
      return {
        segments: plan.segments.length,
        shots: shots.length,
        totalSec: plan.totalSec,
        notes: [
          ...result.data.notes,
          ...extraNotes,
          ...(fitted.note ? [fitted.note] : []),
          ...pendingSceneNote(pendingNos),
          ...(genres.note ? [genres.note] : [])
        ]
      }
    }
  }
}
