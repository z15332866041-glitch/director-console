import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { log } from '../log/logger'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { assertSegmentScene, resolveProfileCapability } from './assetService'
import { currentProjectId, isDefaultEpisode, resolveEpisode, resolveSegmentRef } from './episodeService'
import { recycleSupersededVersions } from './generationRecycle'
import {
  SHOT_BOARD_FIRST_FRAME_LINE,
  narratorAliasesOf,
  segmentShotPlan,
  shotListText,
  singleShotLine
} from './segmentShots'
import type { ShotRow } from './segmentShots'
import { MAX_IMAGE_REFERENCES } from './imageService'
import {
  generationSegmentDir,
  legacySegmentDir,
  videoVersionFromName
} from './generationPaths'

export interface GenerationTask {
  id: string
  segmentNo: number
  /** 任务归属的集；旧行/手工插入的行可能为空，写入时按默认集兜底 */
  episodeId: string | null
  /** 集号（落盘目录 第NN集 用）；取不到时空，执行器按默认集兜底 */
  episodeNo: number | null
  version: number
  state: string
  provider: string
  profileId: string | null
  file: string | null
  errorCode: string | null
  errorMessage?: string | null
  elapsedMs?: number | null
  request: Record<string, unknown> | null
  /** RunningHub 平台任务号（失败时也要有，才能去后台 API 任务列表定位） */
  remoteTaskId?: string | null
  /** 上游原始响应（code/msg/failedReason/taskId 的 JSON） */
  rawError?: string | null
}

export interface GenerationCost {
  amount: number
  unit: 'credit' | 'usd' | 'cny'
  raw?: string
}

export type GenerationExecutor = (task: {
  id: string
  segmentNo: number
  /** 归属集：落盘路径与用量记账都用它 */
  episodeId: string | null
  episodeNo: number | null
  version: number
  prompt: string
  references: string[]
  audioRefs?: string[]
  /** 单镜头任务：该镜头的 id / 镜号 / 时长；段任务为 undefined */
  shot?: { id: string; no: number; durSec: number }
  /** 本次运行专属的中断信号：cancel() 同步触发，绝不受后续 retry() 改库竞态影响 */
  signal?: AbortSignal
}) => Promise<
  | { ok: true; file: string; cost?: GenerationCost; elapsedMs?: number; remoteTaskId?: string }
  | {
      ok: false
      code: string
      message: string
      retryable?: boolean
      cancelled?: boolean
      /** 平台任务号：失败时也要落库，否则后台没有可检索的生成记录 */
      remoteTaskId?: string
      /** 上游原始响应，写入 generation.raw_error */
      rawError?: string
    }
>

/** 提示词指纹：忽略空白与「@图片N = …」上传清单行（这两类每次生成都会按真实 manifest 重写，不算用户改动）。 */
function promptFingerprint(text: string): string {
  return text
    .replace(/^@图片\d+ = .*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface GenerationService {
  enqueue(input: {
    projectPath: string
    /** 不传 = 默认集（第 1 集） */
    episodeId?: string
    segmentNo: number
    profileId?: string
    prompt: string
    audioRefs?: string[]
    references?: string[]
  }): GenerationTask
  list(input: { projectPath: string; episodeId?: string }): GenerationTask[]
  /** 分镜图单镜头生成：参考图顺序 = 已确认分镜图 → 手选资产图，受档案 maxImages 截断。 */
  startShot(input: {
    projectPath: string
    shotId: string
    prompt?: string
    profileId?: string
  }): GenerationTask
  cancel(input: { projectPath: string; id: string }): void
  /** 等待被中断任务的运行器完成清理（含通知 RunningHub 取消远程任务），最多等 timeoutMs */
  waitForCancel?(id: string, timeoutMs?: number): Promise<void>
  retry(input: { projectPath: string; id: string }): void
  rerun(input: { projectPath: string; id: string }): GenerationTask
  recover(input: { projectPath: string }): { interrupted: number }
  versions(input: { projectPath: string; episodeId?: string; segmentNo: number }): { file: string; version: number; bytes: number }[]
  /**
   * 重跑前判断提示词有没有改过：和「上一版成片实际用的那份」比。
   * 没改过 → 直接重跑多半还是类似结果，UI 先提示去提示词页改，用户仍可继续。
   */
  promptDrift(input: { projectPath: string; episodeId?: string; segmentNo: number }): {
    /** true = 提示词已改过（可直接重跑）；false = 与上一版相同 */
    changed: boolean
    /** 本段是否已有过生成任务；没有则无从比较，按「改了」处理 */
    hasPrevious: boolean
    lastVersion: number | null
    currentRev: number | null
  }
  runQueue(input: {
    projectPath: string
    /** 只跑该集排队的任务；不传 = 全项目队列（旧行为） */
    episodeId?: string
    executor: GenerationExecutor
    concurrency?: number
    maxAttempts?: number
    baseDelayMs?: number
    onRetry?: (info: { taskId: string; attempt: number; code: string }) => void
  }): Promise<{ processed: number; failed: number; retried: number; cancelled: number }>
}


const REF_KIND_LABEL: Record<string, string> = { scene: '场景', character: '角色', prop: '道具' }

/**
 * 解析「这次到底用哪个工作流档案」。0.2.6 的自动绑定只写在 enqueue 里，历史任务
 * （workflow_profile_id 为 NULL，或指向已被删掉的档案）走 retry / rerun 时会带着 NULL
 * 一路走到执行器，被执行器的「任务没有绑定工作流档案」直接挡掉——界面停在排队中，
 * RunningHub 后台永远查无记录。这里把同一套口径抽出来，enqueue / retry / rerun 共用：
 * 传了且存在 → 用它；没传或已失效 → 项目只有一个档案就自动绑；没有 → 明确报错；
 * 多个 → 让用户先选，不替用户押。
 */
function resolveProfileIdForRun(db: DatabaseSync, profileId: string | null | undefined): string {
  if (profileId) {
    const hit = db.prepare('SELECT 1 FROM workflow_profile WHERE id = ?').get(profileId)
    if (hit) return profileId
  }
  const all = db.prepare('SELECT id FROM workflow_profile').all() as { id: string }[]
  if (all.length === 1) return all[0]!.id
  if (all.length === 0) {
    throw appError(
      'validate',
      'NO_WORKFLOW_PROFILE',
      '本项目还没有工作流档案，无法提交到 RunningHub。请在「生成」页底部「工作流档案与导入」里导入工作流后再生成。'
    )
  }
  throw appError('validate', 'NO_WORKFLOW_PROFILE', '请先选择要用哪个工作流档案（本项目有多个档案）')
}

/**
 * 打开项目时给历史任务补绑档案：workflow_profile_id 为 NULL 或指向已删档案的行，
 * 在项目只有一个档案时直接补上（多档案不动，避免绑错工作流）。返回补绑条数。
 */
function healOrphanProfiles(db: DatabaseSync): number {
  const profiles = db.prepare('SELECT id FROM workflow_profile').all() as { id: string }[]
  if (profiles.length !== 1) return 0
  const only = profiles[0]!.id
  const r = db
    .prepare(
      `UPDATE generation SET workflow_profile_id = ?
       WHERE (workflow_profile_id IS NULL OR workflow_profile_id NOT IN (SELECT id FROM workflow_profile))
         AND state IN ('queued', 'failed')`
    )
    .run(only)
  const healed = Number(r.changes ?? 0)
  if (healed > 0) log('info', '历史生成任务缺少工作流档案，已按本项目唯一档案补绑', { profileId: only, healed })
  return healed
}

/** 单镜头任务在 request 里带 shotId；段列表/版本历史据此排除，避免串到段卡片。 */
function isShotRequest(request: Record<string, unknown> | null | undefined): request is Record<string, unknown> {
  return Boolean(request && typeof request['shotId'] === 'string')
}

/**
 * 参考音频按工作流档案能力截断；工作流没有音频槽时降级为「不带参考音色」继续跑。
 * 段生成与单镜头生成共用，避免两套降级口径。
 */
function applyAudioRequest(
  db: DatabaseSync,
  request: Record<string, unknown>,
  clips: string[],
  profileId?: string
): void {
  const requested = clips.length
  if (profileId) {
    const p = db.prepare('SELECT capability FROM workflow_profile WHERE id = ?').get(profileId) as
      | { capability: string | null }
      | undefined
    if (!p) throw appError('validate', 'NOT_FOUND', '找不到工作流档案')
    const cap = p.capability ? (JSON.parse(p.capability) as { audioSlots?: number | unknown[] }) : {}
    const slots = Array.isArray(cap.audioSlots) ? cap.audioSlots.length : Number(cap.audioSlots ?? 0)
    const effective = Math.min(requested, slots)
    if (requested > 0 && slots === 0) request['audioRefs'] = []
    request['audio'] = {
      requested,
      effective,
      clips: clips.slice(0, effective),
      degradedReason:
        requested > 0 && slots === 0
          ? 'no_audio_slot'
          : effective < requested
            ? 'not_enough_audio_slots'
            : null
    }
  } else if (requested > 0) {
    request['audio'] = {
      requested,
      effective: 0,
      clips: [],
      degradedReason: 'no_workflow_profile'
    }
  }
}

interface ShotContext {
  shot: ShotRow
  segmentId: string
  segmentNo: number
  episodeId: string | null
  projectId: string
}

function shotContextOf(db: DatabaseSync, shotId: string): ShotContext {
  const row = db
    .prepare(
      `SELECT s.id, s.segment_id, s.no, s.dur_sec, s.size, s.camera, s.visual, s.line, s.speaker,
              s.line_kind, s.sound, seg.no AS segment_no, seg.episode_id, seg.project_id
       FROM shot s JOIN segment seg ON seg.id = s.segment_id WHERE s.id = ?`
    )
    .get(shotId) as Record<string, unknown> | undefined
  if (!row) throw appError('validate', 'NOT_FOUND', '找不到该镜头')
  return {
    shot: {
      id: String(row['id']),
      segment_id: String(row['segment_id']),
      no: Number(row['no']),
      dur_sec: Number(row['dur_sec']),
      size: (row['size'] as string | null) ?? null,
      camera: (row['camera'] as string | null) ?? null,
      visual: String(row['visual'] ?? ''),
      line: (row['line'] as string | null) ?? null,
      speaker: (row['speaker'] as string | null) ?? null,
      line_kind: (row['line_kind'] as string | null) ?? null,
      sound: (row['sound'] as string | null) ?? null
    },
    segmentId: String(row['segment_id']),
    segmentNo: Number(row['segment_no']),
    episodeId: (row['episode_id'] as string | null) ?? null,
    projectId: String(row['project_id'])
  }
}

function parseIdArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function parseImagePaths(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => (item && typeof item === 'object' ? (item as { path?: unknown }).path : undefined))
      .filter((path): path is string => typeof path === 'string' && path.length > 0)
  } catch {
    return []
  }
}

/** 把参考图路径映射成「场景「便利店门口」」这种可读职责；找不到资产时用文件名兜底。 */
interface RefEntry {
  ref: string
  kind: string
  name: string
}

/** 把参考图路径映射到资产（场景/角色/道具）。 */
function refEntries(db: DatabaseSync, refs: string[]): RefEntry[] {
  const rows = db.prepare('SELECT kind, name, images FROM asset').all() as {
    kind: string
    name: string
    images: string | null
  }[]
  const byPath = new Map<string, { kind: string; name: string }>()
  for (const row of rows) {
    let images: { path: string }[] = []
    try {
      images = row.images ? (JSON.parse(row.images) as { path: string }[]) : []
    } catch {
      images = []
    }
    for (const image of images) byPath.set(image.path, { kind: row.kind, name: row.name })
  }
  return refs.map((ref, index) => {
    const hit = byPath.get(ref)
    return { ref: `@图片${index + 1}`, kind: hit?.kind ?? 'other', name: hit?.name ?? `参考图 ${index + 1}` }
  })
}
/**
 * 生成前按真实参考图顺序补齐提示词正文。
 *
 * 新版 MiniMax-H3 六段式模板不再有「参考图清单 / 参考图职责」两行，因此这里
 * 只做两件事：
 * 1. 替换 `{{refLegend}}` 渲染出的 `@图片N = 类别「名称」` 行（找不到就跳过）；
 * 2. 若正文仍有时长预算行，顺带替换（新版模板通常没有，找不到也跳过）。
 * 任何一步找不到目标都不会抛错，避免入队流程被旧/新模板差异打断。
 */
export function patchPromptForRequest(
  db: DatabaseSync,
  prompt: string,
  refs: string[],
  segment: { requestedSec: number; contentSec: number }
): string {
  if (refs.length === 0) return prompt
  const entries = refEntries(db, refs)
  const legendLines = entries.map((e) => {
    const label = REF_KIND_LABEL[e.kind] ?? '资产'
    return `${e.ref} = ${label}「${e.name}」`
  })

  // 1) 替换 @图片N = ... 的连续区块；没有则不插入。
  const lines = prompt.split('\n')
  const legendIndexes = lines
    .map((line, index) => (/^@图片\d+\s*=\s*/.test(line) ? index : -1))
    .filter((index) => index >= 0)
  let out = prompt
  if (legendIndexes.length > 0) {
    const first = legendIndexes[0]!
    const legendSet = new Set(legendIndexes)
    const rebuilt: string[] = []
    let inserted = false
    for (let i = 0; i < lines.length; i++) {
      if (legendSet.has(i)) {
        if (!inserted) {
          rebuilt.push(...legendLines)
          inserted = true
        }
        continue
      }
      rebuilt.push(lines[i]!)
    }
    out = rebuilt.join('\n')
    // 保底：若重建后第一条 legend 没在 first 位置（防御空行差异），此处不影响语义
    void first
  }

  // 2) 可选：仍有旧版时长预算行时更新。
  const budget = `- 时长预算：请求 ${segment.requestedSec}s，有效内容窗 ${segment.contentSec.toFixed(2)}s（前余量 0.5s 静止起幅 + 后余量 0.5s 停稳）；镜头不压缩，装不下整镜后移。`
  out = out.replace(/^- 时长预算：.*$/m, budget)
  return out
}

export function createGenerationService(deps: {
  getDb: (path: string) => DatabaseSync | null
  /** 单段生成时自动解析参考图/参考音频；批量生成会显式传入，避免重复解析。 */
  referencesFor?: (projectPath: string, segmentNo: number, profileId?: string, episodeId?: string) => string[]
  audioRefsFor?: (projectPath: string, segmentNo: number, profileId?: string, episodeId?: string) => string[]
  /** 单镜头音色：按该镜头 speaker 从 audioAssignService 分配结果里挑对应角色的参考音 */
  shotAudioRefsFor?: (
    projectPath: string,
    shot: { segmentNo: number; speaker: string | null },
    profileId?: string,
    episodeId?: string
  ) => string[]
}): GenerationService {
  /** 正在执行中的任务中断控制器：cancel() 同步触发 abort，彻底避免「中断后立刻重试改回 queued 导致旧任务没停」竞态。 */
  const activeRuns = new Map<string, { controller: AbortController; done: Promise<void> }>()

  function rowToTask(row: Record<string, unknown>): GenerationTask {
    return {
      id: String(row['id']),
      segmentNo: Number(row['segment_no'] ?? 0),
      episodeId: row['episode_ref'] === null || row['episode_ref'] === undefined ? null : String(row['episode_ref']),
      episodeNo: row['episode_no'] === null || row['episode_no'] === undefined ? null : Number(row['episode_no']),
      version: Number(row['version']),
      state: String(row['state']),
      provider: String(row['provider']),
      profileId: (row['workflow_profile_id'] as string | null) ?? null,
      file: (row['file'] as string | null) ?? null,
      errorMessage: (row['error_message'] as string | null) ?? null,
      elapsedMs: row['elapsed_ms'] === null || row['elapsed_ms'] === undefined ? null : Number(row['elapsed_ms']),
      errorCode: (row['error_code'] as string | null) ?? null,
      remoteTaskId: (row['remote_task_id'] as string | null) ?? null,
      rawError: (row['raw_error'] as string | null) ?? null,
      request: row['request'] ? (JSON.parse(String(row['request'])) as Record<string, unknown>) : null
    }
  }

  function query(db: DatabaseSync, where = '', params: (string | number | null)[] = []): GenerationTask[] {
    const rows = db
      .prepare(
        `SELECT g.*, s.no AS segment_no, e.no AS episode_no,
                COALESCE(g.episode_id, s.episode_id) AS episode_ref
         FROM generation g
         JOIN segment s ON s.id = g.segment_id
         LEFT JOIN episode e ON e.id = COALESCE(g.episode_id, s.episode_id)
         ${where} ORDER BY g.rowid`
      )
      .all(...params) as Record<string, unknown>[]
    return rows.map(rowToTask)
  }

  return {
    enqueue({ projectPath, episodeId, segmentNo, profileId, prompt, audioRefs, references }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!prompt.trim()) throw appError('validate', 'VALIDATION', '提示词不能为空')
      // 多集段号会重复：先定集再取段，避免把第 2 集第 1 段当成第 1 集第 1 段
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const seg = { id: ref.id, episode_id: ref.episodeId }
      // 工作流档案前置校验：没有档案时任务必然提交不到 RunningHub（后台看不到记录），
      // 现在在入队前就明确拦下，而不是让用户对着「失败」猜。
      // 没显式指定但项目里只有一个档案 → 自动用它，避免「下拉没选」误伤。
      // 口径与 retry / rerun 共用一份（resolveProfileIdForRun），不要再各写一套。
      const effectiveProfileId = resolveProfileIdForRun(db, profileId)
      // 分镜图剥离：段内镜头全被剥离时整段不可再生成，提示改用单镜头入口
      const shotPlan = segmentShotPlan(db, seg.id, currentProjectId(db) ?? '')
      if (shotPlan.total > 0 && shotPlan.remaining === 0) {
        throw appError('validate', 'VALIDATION', '本段所有镜头已改为分镜图单独生成，请用「生成分镜镜头」')
      }
      // 场景门禁：每段必须有可用场景图（手动覆盖时按覆盖列表校验），缺图直接拒绝，避免无场景盲生成
      assertSegmentScene(db, projectPath, segmentNo, episodeId, effectiveProfileId)
      const resolvedRefs = references ?? deps.referencesFor?.(projectPath, segmentNo, effectiveProfileId, episodeId) ?? []
      const resolvedAudioRefs = audioRefs ?? deps.audioRefsFor?.(projectPath, segmentNo, effectiveProfileId, episodeId) ?? []
      const max = db.prepare('SELECT MAX(version) AS v FROM generation WHERE segment_id = ?').get(seg.id) as {
        v: number | null
      }
      const version = (max.v ?? 0) + 1
      const timing = db.prepare('SELECT requested_sec, content_sec FROM segment WHERE id = ?').get(seg.id) as
        | { requested_sec: number; content_sec: number }
        | undefined
      // 段已剥离的镜头不再进 shotList/时长预算：工时用剩余镜头重算后的容器
      const effectiveTiming = shotPlan.timing
      const patchedPrompt = patchPromptForRequest(
        db,
        prompt,
        resolvedRefs,
        {
          requestedSec: effectiveTiming ? effectiveTiming.requestedSec : Number(timing?.requested_sec ?? 15),
          contentSec: effectiveTiming ? effectiveTiming.contentSec : Number(timing?.content_sec ?? 14)
        }
      )
      // 记录本次用的是哪一版提示词：重跑前据此判断「提示词改过没有」，比正文比较可靠
      const revRow = db
        .prepare('SELECT rev, text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
        .get(seg.id) as { rev: number; text: string } | undefined
      const promptRev =
        revRow && promptFingerprint(String(revRow.text)) === promptFingerprint(prompt) ? Number(revRow.rev) : null
      const request: Record<string, unknown> = {
        prompt: patchedPrompt,
        ...(promptRev !== null ? { promptRev } : {}),
        references: resolvedRefs,
        // 生成快照：UI/测试可核对「剥离了几镜、剩余 shotList、重算后的段时长」
        shotList: shotListText(shotPlan.remainingList, narratorAliasesOf(db)),
        segmentTiming: effectiveTiming
          ? {
              requestedSec: effectiveTiming.requestedSec,
              contentSec: effectiveTiming.contentSec,
              frames: effectiveTiming.frames,
              excludedShots: shotPlan.excluded
            }
          : { requestedSec: Number(timing?.requested_sec ?? 15), contentSec: Number(timing?.content_sec ?? 14), excludedShots: 0 }
      }
      applyAudioRequest(db, request, resolvedAudioRefs, effectiveProfileId)
      const id = randomUUID()
      const targetEpisodeId: string | null = seg.episode_id ?? resolveEpisode(db)?.id ?? null
      db.prepare(
        'INSERT INTO generation (id, segment_id, episode_id, version, provider, workflow_profile_id, request, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, seg.id, targetEpisodeId, version, 'runninghub', effectiveProfileId ?? null, JSON.stringify(request), 'queued')
      return query(db, 'WHERE g.id = ?', [id])[0]!
    },

    startShot({ projectPath, shotId, prompt, profileId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ctx = shotContextOf(db, shotId)
      const board = db
        .prepare('SELECT picked_path, enabled, ref_asset_ids FROM shot_board WHERE shot_id = ?')
        .get(shotId) as { picked_path: string | null; enabled: number; ref_asset_ids: string } | undefined
      if (!board) {
        throw appError('validate', 'VALIDATION', '该镜头还没有分镜图：请先在提示词页生成并「确认使用」')
      }
      if (!board.picked_path) {
        throw appError('validate', 'VALIDATION', '该镜头还没有确认分镜图：请先生成候选图并点「确认使用」')
      }
      if (Number(board.enabled) !== 1) {
        throw appError('validate', 'VALIDATION', '该镜头的分镜图未启用：请先点「确认使用」再单独生成')
      }
      const effectiveProfileId = resolveProfileIdForRun(db, profileId)
      // 参考图顺序：已确认分镜图（首帧主参考）→ 手选场景/人物/道具，受档案 maxImages 截断
      const references = [String(board.picked_path)]
      for (const assetId of parseIdArray(board.ref_asset_ids)) {
        const asset = db
          .prepare('SELECT id, name, images FROM asset WHERE id = ? AND project_id = ?')
          .get(assetId, ctx.projectId) as { id: string; name: string; images: string | null } | undefined
        if (!asset) throw appError('validate', 'NOT_FOUND', `参考资产不存在：${assetId}`)
        const images = parseImagePaths(asset.images)
        const first = images[0]
        if (!first) throw appError('validate', 'VALIDATION', `资产「${asset.name}」还没有可用图片`)
        if (!references.includes(first)) references.push(first)
      }
      const maxImages = effectiveProfileId
        ? resolveProfileCapability(db, effectiveProfileId).maxImages
        : MAX_IMAGE_REFERENCES
      const limited = references.slice(0, Math.max(1, maxImages))

      const base = (prompt ?? '').trim() || singleShotLine(ctx.shot, narratorAliasesOf(db))
      const promptText = `${base}\n${SHOT_BOARD_FIRST_FRAME_LINE}`
      const durationSec = Number(ctx.shot.dur_sec) || 0
      const audioClips =
        deps.shotAudioRefsFor?.(
          projectPath,
          { segmentNo: ctx.segmentNo, speaker: ctx.shot.speaker },
          effectiveProfileId,
          ctx.episodeId ?? undefined
        ) ?? []
      const max = db.prepare('SELECT MAX(version) AS v FROM generation WHERE segment_id = ?').get(ctx.segmentId) as {
        v: number | null
      }
      const version = (max.v ?? 0) + 1
      const request: Record<string, unknown> = {
        prompt: promptText,
        references: limited,
        shotId,
        shotNo: ctx.shot.no,
        durationSec,
        shot: { id: shotId, no: ctx.shot.no, durSec: durationSec }
      }
      applyAudioRequest(db, request, audioClips, effectiveProfileId)
      const id = randomUUID()
      db.prepare(
        'INSERT INTO generation (id, segment_id, episode_id, version, provider, workflow_profile_id, request, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        id,
        ctx.segmentId,
        ctx.episodeId,
        version,
        'runninghub',
        effectiveProfileId,
        JSON.stringify(request),
        'queued'
      )
      return query(db, 'WHERE g.id = ?', [id])[0]!
    },

    list({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      // 单镜头任务共享 segment_id，但不属于段成片：段卡片/列表只展示整段任务
      const all = !episodeId
        ? query(db)
        : (() => {
            const episode = resolveEpisode(db, episodeId)
            if (!episode) return []
            return query(db, 'WHERE (s.episode_id = ? OR s.episode_id IS NULL)', [episode.id])
          })()
      return all.filter((task) => !isShotRequest(task.request))
    },

    cancel({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT state FROM generation WHERE id = ?').get(id) as { state: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到任务')
      if (row.state !== 'queued' && row.state !== 'running') {
        throw appError('validate', 'VALIDATION', '只有排队中/运行中的任务可以中断；已完成、已失败或已中断的任务请用重试')
      }
      db.prepare("UPDATE generation SET state = 'cancelled' WHERE id = ?").run(id)
      // 同步立刻唤醒运行中的执行器：0ms 终止轮询并向 RunningHub 发 cancel，不再等 2s 定时检查
      activeRuns.get(id)?.controller.abort()
    },

    async waitForCancel(id, timeoutMs = 5000) {
      const active = activeRuns.get(id)
      if (!active) return
      let timer: NodeJS.Timeout | null = null
      try {
        await Promise.race([
          active.done,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, Math.max(0, timeoutMs))
          })
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    },

    retry({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db
        .prepare('SELECT state, workflow_profile_id FROM generation WHERE id = ?')
        .get(id) as { state: string; workflow_profile_id: string | null } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到任务')
      if (row.state !== 'failed' && row.state !== 'cancelled') {
        throw appError('validate', 'VALIDATION', '只有失败/取消的任务可重试')
      }
      // 重试必须重新解析档案：0.2.6 之前建的历史行 workflow_profile_id 是 NULL，原样重试
      // 只会在执行器里被「任务没有绑定工作流档案」挡掉，一次都不会提交到 RunningHub。
      const profileId = resolveProfileIdForRun(db, row.workflow_profile_id)
      db.prepare(
        "UPDATE generation SET state = 'queued', error_code = NULL, error_message = NULL, workflow_profile_id = ? WHERE id = ?"
      ).run(profileId, id)
    },

    promptDrift({ projectPath, episodeId, segmentNo }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const revRow = db.prepare('SELECT rev, text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1').get(ref.id) as
        | { rev: number; text: string }
        | undefined
      const genRow = db
        .prepare(
          `SELECT version, request FROM generation
           WHERE segment_id = ? AND (request IS NULL OR request NOT LIKE '%"shotId"%')
           ORDER BY version DESC LIMIT 1`
        )
        .get(ref.id) as { version: number; request: string | null } | undefined
      const currentRev = revRow ? Number(revRow.rev) : null
      if (!genRow) {
        return { changed: true, hasPrevious: false, lastVersion: null, currentRev }
      }
      const used = genRow.request ? (JSON.parse(String(genRow.request)) as Record<string, unknown>) : {}
      // 只比正文内容，不比 rev 编号：点「重新渲染」不编辑也会新增 rev，用编号比会误判成「改过了」。
      // 指纹忽略 @图片 清单行（每次按真实 manifest 重写）与空白差异。
      const changed = promptFingerprint(String(revRow?.text ?? '')) !== promptFingerprint(String(used['prompt'] ?? ''))
      return { changed, hasPrevious: true, lastVersion: Number(genRow.version), currentRev }
    },

    versions({ projectPath, episodeId, segmentNo }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      // 指定集时先确认该集确有这一段，避免跨集同号段查错集
      if (!ref) {
        if (episodeId) throw appError('validate', 'NOT_FOUND', `第 ${segmentNo} 段不在该集`)
        return []
      }
      const episode = resolveEpisode(db, ref.episodeId)
      const seen = new Set<string>()
      const found: { file: string; version: number; bytes: number }[] = []
      const add = (rel: string, version: number): void => {
        const abs = join(projectPath, rel)
        if (!existsSync(abs)) return
        const key = process.platform === 'win32' ? abs.toLowerCase() : abs
        if (seen.has(key)) return
        seen.add(key)
        found.push({ file: rel, version, bytes: statSync(abs).size })
      }
      const scanDir = (relDir: string): void => {
        const dir = join(projectPath, relDir)
        if (!existsSync(dir)) return
        for (const f of readdirSync(dir)) {
          const version = videoVersionFromName(f)
          if (version === null) continue
          add(`${relDir}/${f}`, version)
        }
      }
      // 1) DB 记录的相对路径优先：旧项目指向 生成/段NN/...，新项目指向 生成/第NN集/段NN/...
      const rows = db
        .prepare(
          `SELECT version, file FROM generation
           WHERE segment_id = ? AND file IS NOT NULL AND file <> ''
             AND (request IS NULL OR request NOT LIKE '%"shotId"%')
           ORDER BY version`
        )
        .all(ref.id) as { version: number; file: string }[]
      for (const row of rows) add(row.file, Number(row.version))
      // 2) 本集新目录：DB 行被清掉/文件是外部写入时仍能读回
      scanDir(generationSegmentDir(ref.episodeNo, segmentNo))
      // 3) 旧扁平目录兜底（只对默认集：v13 之前的多集项目只有默认集用过旧路径）
      if (episode && isDefaultEpisode(db, episode)) scanDir(legacySegmentDir(segmentNo))
      return found.sort((a, b) => a.version - b.version)
    },

    recover({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const r = db
        .prepare("UPDATE generation SET state = 'failed', error_code = 'INTERRUPTED' WHERE state = 'running'")
        .run()
      // 打开项目顺手自愈历史任务，避免它们重试后被「没绑档案」静默挡掉
      healOrphanProfiles(db)
      return { interrupted: Number(r.changes ?? 0) }
    },

    rerun({ projectPath, id }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM generation WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到任务')
      const segNo = db.prepare(
        'SELECT s.no, s.episode_id FROM generation g JOIN segment s ON s.id = g.segment_id WHERE g.id = ?'
      ).get(id) as { no: number; episode_id: string | null } | undefined
      if (!segNo) throw appError('validate', 'NOT_FOUND', '找不到任务对应分段')
      // 历史行的档案可能是 NULL 或已失效：重跑同样要重新解析，否则新行还是「没绑档案」
      const profileId = resolveProfileIdForRun(db, row['workflow_profile_id'] as string | null)
      assertSegmentScene(db, projectPath, segNo.no, segNo.episode_id ?? undefined, profileId)
      const segId = String(row['segment_id'])
      // 重跑按当前配置重新解析参考图：段级手动覆盖（ref_override）改过之后能立即生效
      const oldRequest = row['request'] ? (JSON.parse(String(row['request'])) as Record<string, unknown>) : {}
      // 单镜头任务重跑必须保留「分镜图第一」的参考图顺序，不能换回整段参考图
      const freshRefs = isShotRequest(oldRequest)
        ? undefined
        : deps.referencesFor?.(projectPath, segNo.no, profileId, segNo.episode_id ?? undefined)
      let request = oldRequest
      if (freshRefs !== undefined) {
        const timing = db.prepare('SELECT requested_sec, content_sec FROM segment WHERE id = ?').get(segId) as
          | { requested_sec: number; content_sec: number }
          | undefined
        request = {
          ...oldRequest,
          prompt: patchPromptForRequest(
            db,
            String(oldRequest['prompt'] ?? ''),
            freshRefs,
            { requestedSec: Number(timing?.requested_sec ?? 15), contentSec: Number(timing?.content_sec ?? 14) }
          ),
          references: freshRefs
        }
      }
      const max = db.prepare('SELECT MAX(version) AS v FROM generation WHERE segment_id = ?').get(segId) as {
        v: number | null
      }
      const version = (max.v ?? 0) + 1
      const newId = randomUUID()
      db.prepare(
        'INSERT INTO generation (id, segment_id, episode_id, version, provider, workflow_profile_id, request, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        newId,
        segId,
        segNo.episode_id ?? (row['episode_id'] as string | null) ?? null,
        version,
        String(row['provider']),
        profileId,
        JSON.stringify(request),
        'queued'
      )
      return query(db, 'WHERE g.id = ?', [newId])[0]!
    },

    async runQueue({ projectPath, episodeId, executor, concurrency = 1, maxAttempts, baseDelayMs, onRetry }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      // 按集跑队列：只消费本集任务，避免在 A 集点「运行」把 B 集排队任务一起跑掉
      const episode = episodeId ? resolveEpisode(db, episodeId) : null
      const readSetting = (key: string, fallback: number): number => {
        const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined
        const n = Number(row?.value ?? fallback)
        return Number.isFinite(n) ? n : fallback
      }
      const attempts = Math.max(1, maxAttempts ?? readSetting('retry.maxAttempts', 3))
      const delayBase = Math.max(0, baseDelayMs ?? readSetting('retry.baseDelayMs', 1000))
      let processed = 0
      let failed = 0
      let retried = 0
      let cancelled = 0

      const pick = (): GenerationTask[] =>
        episode
          ? query(
              db,
              "WHERE g.state = 'queued' AND (g.episode_id = ? OR s.episode_id = ? OR s.episode_id IS NULL)",
              [episode.id, episode.id]
            ).slice(0, Math.max(1, concurrency))
          : query(db, "WHERE g.state = 'queued'").slice(0, Math.max(1, concurrency))
      // 带条件的 claim：取消可能发生在 pick 与 claim 之间，只允许 queued → running
      const claim = db.prepare("UPDATE generation SET state = 'running' WHERE id = ? AND state = 'queued'")
      const done = db.prepare(
        "UPDATE generation SET state = 'done', file = ?, cost = ?, elapsed_ms = ?, remote_task_id = COALESCE(?, remote_task_id) WHERE id = ? AND state = 'running'"
      )
      const fail = db.prepare(
        "UPDATE generation SET state = 'failed', error_code = ?, error_message = ?, remote_task_id = COALESCE(?, remote_task_id), raw_error = ? WHERE id = ? AND state = 'running'"
      )
      const cancelStmt = db.prepare("UPDATE generation SET state = 'cancelled' WHERE id = ? AND state = 'running'")
      const stateStmt = db.prepare('SELECT state FROM generation WHERE id = ?')
      const isCancelled = (id: string): boolean =>
        (stateStmt.get(id) as { state?: string } | undefined)?.state === 'cancelled'
      const argsOf = (task: GenerationTask, signal: AbortSignal): Parameters<GenerationExecutor>[0] => {
        const req = task.request ?? {}
        return {
          id: task.id,
          segmentNo: task.segmentNo,
          episodeId: task.episodeId,
          episodeNo: task.episodeNo,
          version: task.version,
          prompt: String(req['prompt'] ?? ''),
          references: (req['references'] as string[] | undefined) ?? [],
          audioRefs: (req['audio'] as { clips?: string[] } | undefined)?.clips ?? [],
          signal,
          ...(isShotRequest(req)
            ? (() => {
                const raw = req['shot'] as { id?: unknown; no?: unknown; durSec?: unknown } | undefined
                if (!raw || typeof raw['id'] !== 'string') return {}
                return { shot: { id: raw['id'], no: Number(raw['no'] ?? 0), durSec: Number(raw['durSec'] ?? 0) } }
              })()
            : {})
        }
      }

      while (true) {
        const batch = pick()
        if (batch.length === 0) break
        for (const task of batch) {
          // 开始前：已被取消的任务直接跳过，不落库、不记账
          if (isCancelled(task.id)) continue
          const claimed = claim.run(task.id)
          if (Number(claimed.changes ?? 0) === 0) continue
          if (isCancelled(task.id)) continue
          processed++

          const controller = new AbortController()
          let resolveDone!: () => void
          const donePromise = new Promise<void>((resolve) => {
            resolveDone = resolve
          })
          const runEntry = { controller, done: donePromise }
          activeRuns.set(task.id, runEntry)

          let result: Awaited<ReturnType<GenerationExecutor>>
          try {
            result = await executor(argsOf(task, controller.signal))
            let attempt = 1
            // 已经拿到 remoteTaskId 的任务绝不自动重提交（防止 RunningHub 后台已完成/仍在跑时重复扣费）
            while (!result.ok && result.retryable && !result.remoteTaskId && !result.cancelled && !controller.signal.aborted && attempt < attempts) {
              if (controller.signal.aborted || isCancelled(task.id)) break
              onRetry?.({ taskId: task.id, attempt, code: result.code })
              retried++
              if (delayBase > 0) await new Promise((r) => setTimeout(r, delayBase * 2 ** (attempt - 1)))
              if (controller.signal.aborted || isCancelled(task.id)) break
              attempt++
              result = await executor(argsOf(task, controller.signal))
            }
          } finally {
            if (activeRuns.get(task.id) === runEntry) activeRuns.delete(task.id)
            resolveDone()
          }

          // 等待期间被中断：本次运行权威看 controller.signal.aborted，绝不被后续 retry() 改回 queued 蒙蔽
          if (controller.signal.aborted || isCancelled(task.id) || (!result.ok && result.cancelled === true)) {
            cancelled++
            cancelStmt.run(task.id)
            continue
          }
          if (result.ok) {
            const written = done.run(result.file, result.cost ? JSON.stringify(result.cost) : null, result.elapsedMs ?? null, result.remoteTaskId ?? null, task.id)
            if (Number(written.changes ?? 0) === 0 && isCancelled(task.id)) cancelled++
            else {
              // 目录保持整齐：本段（本镜头）只留在原目录，之前重跑的旧成片移进回收站（不删除）
              try {
                recycleSupersededVersions({ db, projectPath, keepGenerationId: task.id, keepFile: result.file })
              } catch {
                /* 回收失败不影响生成结果 */
              }
            }
          } else {
            failed++
            fail.run(result.code, result.message, result.remoteTaskId ?? null, result.rawError ?? null, task.id)
          }
        }
      }
      return { processed, failed, retried, cancelled }
    }
  }
}
