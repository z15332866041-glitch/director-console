import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  appError,
  buildPerformanceGuide,
  genreOrDefault,
  PROMPT_LEVEL_LABELS,
  promptLevelOrDefault,
  ScriptStructuredSchema
} from '@dc/contracts'
import type { PromptLevel, SegmentGenre } from '@dc/contracts'
import { checkConsistency, diffLines, lineAnnotation, renderPrompt, resolveLineKind } from '@dc/core'
import type { ConsistencyIssue, DiffLine } from '@dc/core'
import { commitAll } from './workspaceService'
import { readNarrator } from './narrator'
import { episodeFileTag, resolveEpisode, resolveSegmentRef } from './episodeService'
import type { LlmLike } from './scriptService'
import { buildVisualRewriteRequest, parseVisualRewrite } from './visualRewrite'
import { appendLessons, readLessons } from './selfLearnLessons'

export interface StyleInfo {
  id: string
  displayName: string
  version: string
  model?: string
}

export interface PromptSegment {
  no: number
  text: string
  rev: number
  styleId: string | null
  edited: boolean
  /** 段级覆盖档位；null = 跟随项目默认档 */
  promptLevel: PromptLevel | null
  /** 渲染时实际生效的档位 */
  effectiveLevel: PromptLevel
  /** 项目默认档位（列表里每项都带，方便页面顶部选择） */
  projectLevel: PromptLevel
  genre: SegmentGenre
  /** 该段现存的所有 rev（可能因删除出现空号）；旧调用方不传时按 1..rev 兜底 */
  revs: number[]
}

export interface RenderResult {
  files: string[]
  segments: { no: number; text: string }[]
  /** 档位动作重写的降级信息（LLM 失败/缺镜时回退原文）；UI 可给 warning 提示 */
  warnings: string[]
}

export interface DeleteRevResult {
  no: number
  /** 删除后该段最新的 rev */
  rev: number
  text: string
  /** 剩余版本号（升序） */
  revs: number[]
}

export interface RerunPreview {
  no: number
  baseRev: number
  promptBefore: string
  promptAfter: string
  /** 只含改动行（add/del），不返回未改动的正文 */
  changed: DiffLine[]
}

export interface RerunFeedbackInput {
  projectPath: string
  /** 不传 = 默认集（第 1 集） */
  episodeId?: string
  no: number
  issue: string
  desired?: string
  shotNo?: number | null
  atSec?: number | null
}

export interface RerunFeedbackRow {
  id: string
  segmentNo: number
  shotNo: number | null
  atSec: number | null
  genre: string
  promptLevel: string
  issue: string
  desired: string | null
  accepted: boolean
  createdAt: string
}

export interface RerunResult {
  no: number
  rev: number
  text: string
  feedbackId: string
}

export interface PromptService {
  listStyles(): StyleInfo[]
  list(input: { projectPath: string; episodeId?: string }): PromptSegment[]
  save(input: { projectPath: string; episodeId?: string; no: number; text: string }): PromptSegment
  diff(input: { projectPath: string; episodeId?: string; no: number }): {
    fromRev: number
    toRev: number
    lines: DiffLine[]
  }
  consistency(input: { projectPath: string; episodeId?: string }): {
    issues: ConsistencyIssue[]
    errors: number
    warnings: number
  }
  exportDraft(input: { projectPath: string; episodeId?: string }): { file: string; segments: number }
  rewrite(input: {
    projectPath: string
    episodeId?: string
    no: number
    instruction: string
    llm: LlmLike
  }): Promise<PromptSegment>
  render(input: { projectPath: string; episodeId?: string; styleId: string; no?: number }): RenderResult
  /** IPC 渲染链路：按档位用 LLM 重写 shot.visual 后再落 prompt_rev；失败回退原文并 warning。 */
  renderWithLlm(
    input: { projectPath: string; episodeId?: string; styleId: string; no?: number },
    llmFactory?: () => LlmLike
  ): Promise<RenderResult>
  deleteRev(input: { projectPath: string; episodeId?: string; no: number; rev: number }): DeleteRevResult
  setLevel(input: { projectPath: string; episodeId?: string; level: PromptLevel | null; no?: number }): {
    no: number | null
    level: PromptLevel | null
    projectLevel: PromptLevel
  }
  setGenre(input: {
    projectPath: string
    episodeId?: string
    no: number
    genre: SegmentGenre
  }): { no: number; genre: SegmentGenre }
  aiRerunPreview(input: RerunFeedbackInput & { llm: LlmLike }): Promise<RerunPreview>
  commitRerun(input: RerunFeedbackInput & { accepted: boolean; text?: string; baseRev?: number }): RerunResult
  recordRerun(
    input: RerunFeedbackInput & { accepted: boolean; promptBefore: string; promptAfter: string }
  ): RerunFeedbackRow
  listFeedback(input: { projectPath: string; limit?: number }): RerunFeedbackRow[]
}

interface ShotRow {
  no: number
  dur_sec: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
  /** 台词分类：dialogue / vo / inner / action；旧数据为 null */
  line_kind: string | null
}

export function createPromptService(deps: {
  getDb: (path: string) => DatabaseSync | null
  templatesDir: string
}): PromptService {
  function styleDir(styleId: string): string {
    if (!/^[a-z0-9.-]+$/i.test(styleId)) throw appError('validate', 'VALIDATION', '模板 id 非法')
    const dir = join(deps.templatesDir, styleId)
    if (!existsSync(join(dir, 'template.md')) || !existsSync(join(dir, 'meta.json'))) {
      throw appError('validate', 'NOT_FOUND', `找不到模板：${styleId}`)
    }
    return dir
  }

  function insertRev(
    db: DatabaseSync,
    segmentId: string,
    text: string,
    styleId: string,
    styleVersion: string,
    createdBy: 'template' | 'manual' | 'ai'
  ): number {
    const max = db.prepare('SELECT MAX(rev) AS r FROM prompt_rev WHERE segment_id = ?').get(segmentId) as { r: number | null }
    const rev = (max.r ?? 0) + 1
    db.prepare(
      'INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(randomUUID(), segmentId, rev, text, 'director-console', styleId, styleVersion, createdBy)
    return rev
  }

  function projectLevelOf(db: DatabaseSync): PromptLevel {
    const row = db.prepare('SELECT prompt_level FROM project LIMIT 1').get() as { prompt_level: string | null } | undefined
    return promptLevelOrDefault(row?.prompt_level)
  }

  interface SegmentContext {
    id: string
    projectId: string
    no: number
    promptLevel: PromptLevel | null
    effectiveLevel: PromptLevel
    genre: SegmentGenre
    projectLevel: PromptLevel
    /** 段所属集号与落盘子目录（默认集为 null，沿用旧的扁平路径） */
    episodeNo: number
    fileTag: string | null
  }

  /**
   * 按「集 + 集内段号」定位段。
   * 多集之后段号会重复，不能再直接 `WHERE no = ?`；不传 episodeId 时落到默认集。
   */
  function segmentContext(db: DatabaseSync, no: number, episodeId?: string): SegmentContext {
    const ref = resolveSegmentRef(db, no, episodeId)
    if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${no} 段`)
    const row = db
      .prepare('SELECT id, project_id, no, prompt_level, genre FROM segment WHERE id = ?')
      .get(ref.id) as
      | { id: string; project_id: string; no: number; prompt_level: string | null; genre: string | null }
      | undefined
    if (!row) throw appError('validate', 'NOT_FOUND', `找不到第 ${no} 段`)
    const projectLevel = projectLevelOf(db)
    const override = row.prompt_level ? promptLevelOrDefault(row.prompt_level) : null
    return {
      id: row.id,
      projectId: row.project_id,
      no: Number(row.no),
      promptLevel: override,
      effectiveLevel: override ?? projectLevel,
      genre: genreOrDefault(row.genre),
      projectLevel,
      episodeNo: ref.episodeNo,
      fileTag: ref.fileTag
    }
  }

  /** 提示词落盘目录：默认集沿用 提示词/，其他集放 提示词/第NN集/，避免互相覆盖。 */
  function promptDir(projectPath: string, fileTag: string | null): string {
    const dir = fileTag ? join(projectPath, '提示词', fileTag) : join(projectPath, '提示词')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  function promptFile(projectPath: string, fileTag: string | null, no: number): string {
    return join(promptDir(projectPath, fileTag), `段-${String(no).padStart(3, '0')}.md`)
  }

  function latestPrompt(db: DatabaseSync, segmentId: string): { text: string; rev: number; style_id: string; style_version: string } {
    const row = db
      .prepare('SELECT text, rev, style_id, style_version FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
      .get(segmentId) as { text: string; rev: number; style_id: string; style_version: string } | undefined
    if (!row) throw appError('validate', 'VALIDATION', '该段还没有提示词，先渲染')
    return row
  }

  /** 只保留改动行：重跑对话框只展示改动句，不展示全文；空行不算改动句。 */
  function changedLines(before: string, after: string): DiffLine[] {
    return diffLines(before, after).filter((l) => l.type !== 'same' && l.text.trim() !== '')
  }

  const ANNOTATION_TOKENS = ['（开口', '（旁白', '（内心独白', '（动作']

  function countOf(haystack: string, needle: string): number {
    let index = 0
    let count = 0
    while ((index = haystack.indexOf(needle, index)) >= 0) {
      count++
      index += needle.length
    }
    return count
  }

  /**
   * AI 改提示词的红线：保留台词标注（开口/画外/内心）与台词原文，不得删台词。
   * 违例直接拒绝，避免把「少一句台词」当成顺手优化。
   */
  function assertDialogueKept(before: string, after: string): void {
    for (const token of ANNOTATION_TOKENS) {
      if (countOf(after, token) < countOf(before, token)) {
        throw appError('validate', 'VALIDATION', `AI 修改删掉了台词标注${token}…），已拒绝；请换个说法重试。`)
      }
    }
    for (const line of before.split('\n')) {
      if (!ANNOTATION_TOKENS.some((token) => line.includes(token))) continue
      const match = /^镜\s*\d+\s+[^：]+：(.+?)(（[^）]*）)$/.exec(line.trim())
      if (!match) continue
      const dialogue = match[1]!.trim()
      if (dialogue && !after.includes(dialogue)) {
        throw appError('validate', 'VALIDATION', `AI 修改删改了台词「${dialogue}」，已拒绝；请调整反馈后重试。`)
      }
    }
  }

  function insertFeedback(
    db: DatabaseSync,
    ctx: SegmentContext,
    input: { issue: string; desired?: string; shotNo?: number | null; atSec?: number | null; promptBefore: string; promptAfter: string; accepted: boolean }
  ): string {
    const id = randomUUID()
    db.prepare(
      `INSERT INTO rerun_feedback
       (id, project_id, segment_no, shot_no, at_sec, genre, prompt_level, issue, desired, prompt_before, prompt_after, diff, accepted, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      ctx.projectId,
      ctx.no,
      input.shotNo ?? null,
      input.atSec ?? null,
      ctx.genre,
      ctx.effectiveLevel,
      input.issue.trim() || '未注明',
      input.desired?.trim() || null,
      input.promptBefore,
      input.promptAfter,
      JSON.stringify(changedLines(input.promptBefore, input.promptAfter)),
      input.accepted ? 1 : 0,
      new Date().toISOString()
    )
    return id
  }

  function rerunEditSystem(ctx: SegmentContext): string {
    const level = PROMPT_LEVEL_LABELS[ctx.effectiveLevel]
    const genre = ctx.genre === 'action' ? '武戏（打斗/追逐/身体冲突）' : '文戏（对话/情绪/日常）'
    return `你是短剧视频提示词编辑。只改与用户「不满意 / 希望改成」直接相关的句子，其余原样保留。
硬约束：
- 台词标注（开口 / 画外 / 内心独白）与台词原文必须原样保留，不得删除、改写或新增台词。
- 参考图职责与编号（@图片N / 图片N）必须保留。
- 当前表演档位：${level}；当前剧情类型：${genre}，保持原有档位风格与武戏写法。
- 不新增与反馈无关的事实，不解释，不输出代码块，只输出修改后的完整提示词。`
  }

  function feedbackView(row: Record<string, unknown>): RerunFeedbackRow {
    return {
      id: String(row['id']),
      segmentNo: Number(row['segment_no']),
      shotNo: row['shot_no'] === null || row['shot_no'] === undefined ? null : Number(row['shot_no']),
      atSec: row['at_sec'] === null || row['at_sec'] === undefined ? null : Number(row['at_sec']),
      genre: String(row['genre']),
      promptLevel: String(row['prompt_level']),
      issue: String(row['issue']),
      desired: (row['desired'] as string | null) ?? null,
      accepted: Number(row['accepted']) === 1,
      createdAt: String(row['created_at'])
    }
  }

  function feedbackViewById(db: DatabaseSync, id: string): RerunFeedbackRow {
    const row = db.prepare('SELECT * FROM rerun_feedback WHERE id = ?').get(id) as Record<string, unknown> | undefined
    if (!row) throw appError('local', 'DB_CORRUPTED', '重跑反馈写入后读不到')
    return feedbackView(row)
  }

  function promptSegmentView(db: DatabaseSync, no: number, episodeId?: string): PromptSegment {
    const ctx = segmentContext(db, no, episodeId)
    const row = db
      .prepare('SELECT text, rev, style_id, created_by FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
      .get(ctx.id) as { text: string; rev: number; style_id: string; created_by: string } | undefined
    const revs = (
      db.prepare('SELECT rev FROM prompt_rev WHERE segment_id = ? ORDER BY rev').all(ctx.id) as { rev: number }[]
    ).map((item) => Number(item.rev))
    return {
      no,
      text: row?.text ?? '',
      rev: row?.rev ?? 0,
      styleId: row?.style_id ?? null,
      edited: row?.created_by === 'manual',
      promptLevel: ctx.promptLevel,
      effectiveLevel: ctx.effectiveLevel,
      projectLevel: ctx.projectLevel,
      genre: ctx.genre,
      revs
    }
  }

  interface RenderContext {
    db: DatabaseSync
    projectPath: string
    episodeNo: number
    fileTag: string | null
    styleId: string
    styleVersion: string
    body: string
    aspect: string
    projectLevel: PromptLevel
    narratorAliases: string[]
    segs: Record<string, unknown>[]
  }

  /** 渲染前统一取上下文：模板、项目画幅、本集段列表、旁白别名。 */
  function renderContextOf(input: {
    projectPath: string
    episodeId?: string
    styleId: string
    no?: number
  }): RenderContext {
    const db = deps.getDb(input.projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    const project = db.prepare('SELECT aspect, fps, prompt_level FROM project LIMIT 1').get() as
      | { aspect: string | null; fps: number | null; prompt_level: string | null }
      | undefined
    if (!project) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
    const projectLevel = promptLevelOrDefault(project.prompt_level)
    // 只渲染本集：多集段号会重复，不按集过滤会把整部剧的段都渲染一遍
    const episode = resolveEpisode(db, input.episodeId)
    if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')
    const fileTag = episodeFileTag(db, episode)

    const dir = styleDir(input.styleId)
    const body = readFileSync(join(dir, 'template.md'), 'utf-8')
    const segs = (
      input.no === undefined
        ? db.prepare('SELECT * FROM segment WHERE (episode_id = ? OR episode_id IS NULL) ORDER BY no').all(episode.id)
        : db
            .prepare('SELECT * FROM segment WHERE (episode_id = ? OR episode_id IS NULL) AND no = ?')
            .all(episode.id, input.no)
    ) as Record<string, unknown>[]
    if (segs.length === 0) {
      throw appError(
        'validate',
        'VALIDATION',
        input.no === undefined ? '还没有分镜，先到分镜页生成' : `找不到第 ${input.no} 段`
      )
    }
    const narratorAliases = readNarrator(db)?.aliases ?? []
    const styleVersion = String(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf-8'))['version'] ?? '?')
    return {
      db,
      projectPath: input.projectPath,
      episodeNo: episode.no,
      fileTag,
      styleId: input.styleId,
      styleVersion,
      body,
      aspect: project.aspect ?? '9:16',
      projectLevel,
      narratorAliases,
      segs
    }
  }

  function shotRowsOf(db: DatabaseSync, segmentId: string): ShotRow[] {
    return db.prepare('SELECT * FROM shot WHERE segment_id = ? ORDER BY no').all(segmentId) as unknown as ShotRow[]
  }

  function shotListText(shots: ShotRow[], narratorAliases: string[]): string {
    let cursor = 0
    return shots
      .map((shot, index) => {
        const start = cursor
        cursor += Number(shot.dur_sec)
        const spoken = shot.line
          ? `｜${shot.speaker ?? '未知'}${lineAnnotation(resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, narratorAliases))}：<d>${shot.line}</d>`
          : ''
        return `${index + 1}. ${start.toFixed(1)}–${cursor.toFixed(1)}s｜${shot.size ?? '中景'}｜${shot.visual}${spoken}｜${shot.camera ?? '固定'}`
      })
      .join('\n')
  }

  function dialogueText(shots: ShotRow[], narratorAliases: string[]): string {
    return (
      shots
        .filter((shot) => shot.line)
        .map((shot) => {
          // 台词按类标注：对白开口、旁白/心声画外且画面人物不开口，避免模型给旁白配口型
          const kind = resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, narratorAliases)
          return `镜${shot.no} ${shot.speaker ?? '未知'}：${shot.line}${lineAnnotation(kind)}`
        })
        .join('\n') || '（本段无台词）'
    )
  }

  /** 把一段的镜头列表渲染成提示词、落盘并写一条 prompt_rev。 */
  function writeSegmentRender(ctx: RenderContext, seg: Record<string, unknown>, shots: ShotRow[]): { file: string; no: number; text: string } {
    const rendered = renderPrompt(ctx.body, {
      aspect: ctx.aspect,
      refImages: '（生成时按实际参考图清单填入）',
      durationSec: String(seg['requested_sec']),
      contentSec: Number(seg['content_sec']).toFixed(2),
      leadInSec: String(seg['lead_in_sec'] ?? 0.5),
      tailOutSec: String(seg['tail_out_sec'] ?? 0.5),
      shotList: shotListText(shots, ctx.narratorAliases),
      dialogueLines: dialogueText(shots, ctx.narratorAliases),
      styleNotes: ''
    })
    if (rendered.missing.length) {
      throw appError('validate', 'VALIDATION', `模板缺少变量：${rendered.missing.join(', ')}`)
    }

    // 档位与文戏/武戏规则注入正文：simple/emotion/detailed + action 追加武戏段
    const level = promptLevelOrDefault(seg['prompt_level'] ?? ctx.projectLevel)
    const genre = genreOrDefault(seg['genre'])
    const text = `${rendered.text.trimEnd()}\n\n${buildPerformanceGuide({ level, genre })}\n`
    const segNo = Number(seg['no'])
    const file = promptFile(ctx.projectPath, ctx.fileTag, segNo)
    writeFileSync(file, text, 'utf-8')
    insertRev(ctx.db, String(seg['id']), text, ctx.styleId, ctx.styleVersion, 'template')
    return { file, no: segNo, text }
  }

  /**
   * 按档位重写该段所有 shot.visual：一次 LLM 调用；只返回新 visual，不动 shot 表。
   * simple 原样返回；LLM 不可用/失败/缺镜时回退原文并给出 warning。
   */
  async function rewriteShotsForLevel(
    level: PromptLevel,
    genre: SegmentGenre,
    shots: ShotRow[],
    llmFactory?: () => LlmLike,
    lessons: string[] = []
  ): Promise<{ shots: ShotRow[]; warning: string | null }> {
    if (level === 'simple' || shots.length === 0) return { shots, warning: null }
    const label = PROMPT_LEVEL_LABELS[level]
    if (!llmFactory) return { shots, warning: `档位「${label}」动作重写未接入 LLM，已保留原文` }
    let llm: LlmLike
    try {
      llm = llmFactory()
    } catch (e) {
      return { shots, warning: `档位「${label}」动作重写不可用（${e instanceof Error ? e.message : String(e)}），已保留原文` }
    }
    try {
      const request = buildVisualRewriteRequest({
        level,
        genre,
        shots: shots.map((shot) => ({
          no: shot.no,
          size: shot.size,
          camera: shot.camera,
          visual: shot.visual,
          line: shot.line,
          speaker: shot.speaker
        }))
      })
      const result = await llm.completeJson(
        { ...request, system: appendLessons(request.system ?? '', lessons) },
        parseVisualRewrite
      )
      if (!result.ok) {
        return { shots, warning: `档位「${label}」动作重写失败（${result.error.message}），已保留原文` }
      }
      const byNo = new Map(result.data.map((item) => [item.no, item.visual]))
      let missing = 0
      const next = shots.map((shot) => {
        const visual = byNo.get(shot.no)
        if (visual === undefined) {
          missing++
          return shot
        }
        return { ...shot, visual }
      })
      return {
        shots: next,
        warning:
          missing > 0
            ? `档位「${label}」只重写了 ${shots.length - missing}/${shots.length} 镜，其余保留原文`
            : null
      }
    } catch (e) {
      return { shots, warning: `档位「${label}」动作重写失败（${e instanceof Error ? e.message : String(e)}），已保留原文` }
    }
  }

  return {
    list({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const episode = resolveEpisode(db, episodeId)
      if (!episode) return []
      const segs = db
        .prepare('SELECT no FROM segment WHERE (episode_id = ? OR episode_id IS NULL) ORDER BY no')
        .all(episode.id) as { no: number }[]
      return segs.map((seg) => promptSegmentView(db, Number(seg.no), episodeId))
    },

    save({ projectPath, episodeId, no, text }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!text.trim()) throw appError('validate', 'VALIDATION', '提示词不能为空')
      const ctx = segmentContext(db, no, episodeId)
      const latest = db
        .prepare('SELECT style_id, style_version FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
        .get(ctx.id) as { style_id: string; style_version: string } | undefined
      insertRev(db, ctx.id, text, latest?.style_id ?? 'manual', latest?.style_version ?? '?', 'manual')
      writeFileSync(promptFile(projectPath, ctx.fileTag, no), text, 'utf-8')
      commitAll(
        projectPath,
        `[④提示词] 手改: 第 ${ctx.episodeNo} 集第 ${no} 段 rev${promptSegmentView(db, no, episodeId).rev}`
      )
      return promptSegmentView(db, no, episodeId)
    },

    diff({ projectPath, episodeId, no }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ctx = segmentContext(db, no, episodeId)
      const revs = db
        .prepare('SELECT rev, text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 2')
        .all(ctx.id) as { rev: number; text: string }[]
      if (revs.length < 2) throw appError('validate', 'VALIDATION', '需要至少两个版本才能比较')
      const [to, from] = revs
      return { fromRev: from!.rev, toRev: to!.rev, lines: diffLines(from!.text, to!.text) }
    },

    exportDraft({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const project = db.prepare('SELECT name, aspect FROM project LIMIT 1').get() as
        | { name: string; aspect: string | null }
        | undefined
      const segs = this.list({ projectPath, episodeId })
      if (segs.length === 0 || segs.every((s) => !s.text.trim())) {
        throw appError('validate', 'VALIDATION', '还没有提示词，先渲染')
      }

      const episode = resolveEpisode(db, episodeId)
      const dir = promptDir(projectPath, episode ? episodeFileTag(db, episode) : null)
      const readJson = (name: string): unknown => {
        const f = join(dir, name)
        return existsSync(f) ? JSON.parse(readFileSync(f, 'utf-8')) : null
      }
      const validation = readJson('一致性报告.json') as { issues?: { level: string; message: string }[] } | null
      const style = segs.find((s) => s.styleId)?.styleId ?? '未知'

      const lines: string[] = []
      lines.push('# 导演台提示词草稿', '')
      lines.push(`- 项目：${project?.name ?? '未命名'}｜画幅：${project?.aspect ?? '9:16'}`)
      lines.push(`- 模板：${style}｜导出时间：${new Date().toISOString()}`)
      lines.push(`- 段数：${segs.length}`, '')
      if (validation?.issues?.length) {
        lines.push('## 一致性摘要', '')
        for (const i of validation.issues.slice(0, 10)) lines.push(`- [${i.level}] ${i.message}`)
        lines.push('')
      }

      for (const seg of segs) {
        const ctx = segmentContext(db, seg.no, episodeId)
        const row = db
          .prepare('SELECT requested_sec, content_sec, frames FROM segment WHERE id = ?')
          .get(ctx.id) as { requested_sec: number; content_sec: number; frames: number } | undefined
        lines.push(`## 第 ${ctx.episodeNo} 集 第 ${seg.no} 段`)
        if (row) {
          lines.push(
            `- 请求 ${row.requested_sec}s｜内容窗 ${Number(row.content_sec).toFixed(2)}s｜帧 ${row.frames}（rev${seg.rev}）`
          )
        }
        lines.push('', '```text', seg.text.trim(), '```', '')
      }

      const file = join(dir, '草稿.md')
      writeFileSync(file, lines.join('\n'), 'utf-8')
      commitAll(projectPath, `[④提示词] 导出草稿: 第 ${episode?.no ?? 1} 集 ${segs.length} 段`)
      return { file, segments: segs.length }
    },

    consistency({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const episode = resolveEpisode(db, episodeId)
      const row = db
        .prepare(
          'SELECT structured FROM script_doc WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL ORDER BY rowid DESC LIMIT 1'
        )
        .get(episode?.id ?? '') as { structured: string } | undefined
      const structured = row ? ScriptStructuredSchema.parse(JSON.parse(row.structured)) : undefined
      const prompts = this.list({ projectPath, episodeId })
      const result = checkConsistency({
        characters: structured?.extraction?.characters.map((c) => ({ name: c.name, aliases: c.aliases })) ?? [],
        scenes: structured?.extraction?.scenes.map((s) => ({ name: s.name })) ?? [],
        prompts: prompts.map((p) => ({ no: p.no, text: p.text }))
      })
      const dir = promptDir(projectPath, episode ? episodeFileTag(db, episode) : null)
      writeFileSync(join(dir, '一致性报告.json'), JSON.stringify(result, null, 2), 'utf-8')
      commitAll(projectPath, `[④提示词] 一致性: 第 ${episode?.no ?? 1} 集 ${result.errors} error / ${result.warnings} warn`)
      return result
    },

    async rewrite({ projectPath, episodeId, no, instruction, llm }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!instruction.trim()) throw appError('validate', 'VALIDATION', '请填写改写指令')
      const ctx = segmentContext(db, no, episodeId)
      const latest = db
        .prepare('SELECT text, style_id, style_version FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
        .get(ctx.id) as { text: string; style_id: string; style_version: string } | undefined
      if (!latest) throw appError('validate', 'VALIDATION', '该段还没有提示词')
      if (!llm.complete) throw appError('run', 'PROVIDER_ERROR', '当前 LLM 不支持文本改写')
      const result = await llm.complete({
        system: appendLessons(
          '你是短剧提示词编辑。按用户指令改写提示词，保持原有段落结构与变量说明，不新增事实、不解释。只输出改写后的全文。',
          readLessons(db)
        ),
        temperature: 0.3,
        messages: [{ role: 'user', content: `指令：${instruction}\n\n原文：\n${latest.text}` }]
      })
      if (!result.ok) throw result.error
      const text = result.data.trim()
      if (!text) throw appError('run', 'PROVIDER_ERROR', 'LLM 返回空内容')
      const rev = insertRev(db, ctx.id, text, latest.style_id, latest.style_version, 'ai')
      writeFileSync(promptFile(projectPath, ctx.fileTag, no), text, 'utf-8')
      commitAll(projectPath, `[④提示词] 改写: 第 ${ctx.episodeNo} 集第 ${no} 段 rev${rev}`)
      return promptSegmentView(db, no, episodeId)
    },

    listStyles() {
      if (!existsSync(deps.templatesDir)) return []
      return readdirSync(deps.templatesDir)
        .filter((name) => existsSync(join(deps.templatesDir, name, 'template.md')))
        .map((id) => {
          const meta = JSON.parse(readFileSync(join(deps.templatesDir, id, 'meta.json'), 'utf-8')) as Record<string, unknown>
          return {
            id,
            displayName: String(meta['displayName'] ?? id),
            version: String(meta['version'] ?? '?'),
            ...(meta['model'] ? { model: String(meta['model']) } : {})
          }
        })
    },

    setLevel({ projectPath, episodeId, level, no }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (no === undefined) {
        if (!level) throw appError('validate', 'VALIDATION', '项目默认档位不能清空')
        db.prepare('UPDATE project SET prompt_level = ?').run(level)
        commitAll(projectPath, `[④提示词] 项目默认档位: ${PROMPT_LEVEL_LABELS[level]}`)
        return { no: null, level, projectLevel: level }
      }
      const ctx = segmentContext(db, no, episodeId)
      db.prepare('UPDATE segment SET prompt_level = ? WHERE id = ?').run(level, ctx.id)
      const label = level ? PROMPT_LEVEL_LABELS[level] : `默认（${PROMPT_LEVEL_LABELS[ctx.projectLevel]}）`
      commitAll(projectPath, `[④提示词] 第 ${ctx.episodeNo} 集第 ${no} 段档位: ${label}`)
      return { no, level, projectLevel: ctx.projectLevel }
    },

    setGenre({ projectPath, episodeId, no, genre }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ctx = segmentContext(db, no, episodeId)
      db.prepare('UPDATE segment SET genre = ? WHERE id = ?').run(genre, ctx.id)
      commitAll(projectPath, `[④提示词] 第 ${ctx.episodeNo} 集第 ${no} 段剧情类型: ${genre === 'action' ? '武戏' : '文戏'}`)
      return { no, genre }
    },

    async aiRerunPreview({ projectPath, episodeId, no, issue, desired, llm }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!issue.trim() && !(desired ?? '').trim()) {
        throw appError('validate', 'VALIDATION', '先勾一个不满意项，或写清希望改成什么')
      }
      if (!llm.complete) throw appError('run', 'PROVIDER_ERROR', '当前 LLM 不支持文本改写')
      const ctx = segmentContext(db, no, episodeId)
      const latest = latestPrompt(db, ctx.id)
      const result = await llm.complete({
        system: appendLessons(rerunEditSystem(ctx), readLessons(db)),
        temperature: 0.3,
        messages: [
          {
            role: 'user',
            content: `不满意：${issue.trim() || '（未选）'}\n希望改成：${(desired ?? '').trim() || '（未填写，按不满意项改）'}\n\n原文：\n${latest.text}`
          }
        ]
      })
      if (!result.ok) throw result.error
      const after = result.data.trim().replace(/^```[a-zA-Z]*\n?/, '').replace(/\n?```$/, '').trim()
      if (!after) throw appError('run', 'PROVIDER_ERROR', 'LLM 返回空内容')
      if (after.includes('{{')) throw appError('validate', 'VALIDATION', 'AI 返回的提示词含未替换变量，已拒绝')
      assertDialogueKept(latest.text, after)
      return {
        no,
        baseRev: latest.rev,
        promptBefore: latest.text,
        promptAfter: after,
        changed: changedLines(latest.text, after)
      }
    },

    commitRerun({ projectPath, episodeId, no, issue, desired, shotNo, atSec, accepted, text, baseRev }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!issue.trim() && !(desired ?? '').trim()) {
        throw appError('validate', 'VALIDATION', '先勾一个不满意项，或写清希望改成什么')
      }
      const ctx = segmentContext(db, no, episodeId)
      const latest = latestPrompt(db, ctx.id)
      if (baseRev !== undefined && latest.rev !== baseRev) {
        throw appError('validate', 'VALIDATION', '提示词已被改动，请重新打开重跑对话框')
      }
      let after = latest.text
      let rev = latest.rev
      if (text !== undefined) {
        if (!text.trim()) throw appError('validate', 'VALIDATION', '修改后的提示词不能为空')
        if (text.includes('{{')) throw appError('validate', 'VALIDATION', '修改后的提示词含未替换变量')
        assertDialogueKept(latest.text, text)
        rev = insertRev(db, ctx.id, text, latest.style_id, latest.style_version, 'ai')
        writeFileSync(promptFile(projectPath, ctx.fileTag, no), text, 'utf-8')
        after = text
      }
      const feedbackId = insertFeedback(db, ctx, {
        issue,
        desired,
        shotNo,
        atSec,
        promptBefore: latest.text,
        promptAfter: after,
        accepted
      })
      commitAll(
        projectPath,
        text !== undefined
          ? `[④提示词] 重跑改写: 第 ${ctx.episodeNo} 集第 ${no} 段 rev${rev}（${accepted ? '采纳 AI' : '直接重抽'}）`
          : `[④提示词] 重跑反馈: 第 ${ctx.episodeNo} 集第 ${no} 段（直接重抽）`
      )
      return { no, rev, text: after, feedbackId }
    },

    recordRerun({ projectPath, episodeId, no, issue, desired, shotNo, atSec, accepted, promptBefore, promptAfter }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!issue.trim() && !(desired ?? '').trim()) {
        throw appError('validate', 'VALIDATION', '先勾一个不满意项，或写清希望改成什么')
      }
      if (!promptBefore.trim()) throw appError('validate', 'VALIDATION', '重跑前该段没有提示词')
      const ctx = segmentContext(db, no, episodeId)
      const feedbackId = insertFeedback(db, ctx, {
        issue,
        desired,
        shotNo,
        atSec,
        promptBefore,
        promptAfter,
        accepted
      })
      commitAll(projectPath, `[④提示词] 重渲染反馈: 第 ${ctx.episodeNo} 集第 ${no} 段`)
      return feedbackViewById(db, feedbackId)
    },

    listFeedback({ projectPath, limit }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!project) return []
      const rows = db
        .prepare('SELECT * FROM rerun_feedback WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(project.id, Math.max(1, Math.min(500, limit ?? 50))) as Record<string, unknown>[]
      return rows.map((row) => feedbackView(row))
    },

    render(input) {
      const ctx = renderContextOf(input)
      const files: string[] = []
      const segments: { no: number; text: string }[] = []
      for (const seg of ctx.segs) {
        const shots = shotRowsOf(ctx.db, String(seg['id']))
        const written = writeSegmentRender(ctx, seg, shots)
        files.push(written.file)
        segments.push({ no: written.no, text: written.text })
      }
      commitAll(ctx.projectPath, `[④提示词] 渲染: ${ctx.styleId}，第 ${ctx.episodeNo} 集 ${segments.length} 段`)
      return { files, segments, warnings: [] }
    },

    async renderWithLlm(input, llmFactory) {
      const ctx = renderContextOf(input)
      const lessons = readLessons(ctx.db)
      const files: string[] = []
      const segments: { no: number; text: string }[] = []
      const warnings: string[] = []
      for (const seg of ctx.segs) {
        let shots = shotRowsOf(ctx.db, String(seg['id']))
        const segNo = Number(seg['no'])
        const level = promptLevelOrDefault(seg['prompt_level'] ?? ctx.projectLevel)
        const genre = genreOrDefault(seg['genre'])
        const rewritten = await rewriteShotsForLevel(level, genre, shots, llmFactory, lessons)
        if (rewritten.warning) warnings.push(`第 ${segNo} 段：${rewritten.warning}`)
        shots = rewritten.shots
        const written = writeSegmentRender(ctx, seg, shots)
        files.push(written.file)
        segments.push({ no: written.no, text: written.text })
      }
      commitAll(ctx.projectPath, `[④提示词] 渲染: ${ctx.styleId}，第 ${ctx.episodeNo} 集 ${segments.length} 段`)
      return { files, segments, warnings }
    },

    deleteRev({ projectPath, episodeId, no, rev }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ctx = segmentContext(db, no, episodeId)
      const rows = db
        .prepare('SELECT rev FROM prompt_rev WHERE segment_id = ? ORDER BY rev')
        .all(ctx.id) as { rev: number }[]
      if (rows.length === 0) throw appError('validate', 'VALIDATION', '该段还没有提示词版本')
      const revs = rows.map((row) => Number(row.rev))
      if (!revs.includes(rev)) throw appError('validate', 'NOT_FOUND', `找不到 V${rev}`)
      if (revs.length <= 1) throw appError('validate', 'VALIDATION', '至少保留一版提示词，不能删到 0 版')
      const latest = revs[revs.length - 1]!
      if (rev === latest) throw appError('validate', 'VALIDATION', '不能删除当前版本；请先切到其他版本再删')
      db.prepare('DELETE FROM prompt_rev WHERE segment_id = ? AND rev = ?').run(ctx.id, rev)
      const remaining = revs.filter((item) => item !== rev)
      const latestRow = db
        .prepare('SELECT text, rev FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
        .get(ctx.id) as { text: string; rev: number } | undefined
      if (!latestRow) throw appError('local', 'DB_CORRUPTED', '删除版本后读不到剩余提示词')
      // 本地版本 md 跟着删：当前段文件重写为剩余最新正文，历史版本文件若存在一并清掉
      writeFileSync(promptFile(projectPath, ctx.fileTag, no), latestRow.text, 'utf-8')
      const pad = String(no).padStart(3, '0')
      const dir = promptDir(projectPath, ctx.fileTag)
      for (const candidate of [
        join(dir, '版本', `段-${pad}.v${rev}.md`),
        join(dir, '版本', `段-${pad}.rev${rev}.md`),
        join(dir, `段-${pad}.v${rev}.md`),
        join(dir, `段-${pad}.rev${rev}.md`)
      ]) {
        if (existsSync(candidate)) rmSync(candidate, { force: true })
      }
      commitAll(projectPath, `[④提示词] 删除版本: 第 ${ctx.episodeNo} 集第 ${no} 段 V${rev}（余 ${remaining.length} 版）`)
      return { no, rev: Number(latestRow.rev), text: latestRow.text, revs: remaining }
    }
  }
}
