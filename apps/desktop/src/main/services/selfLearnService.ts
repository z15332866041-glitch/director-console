import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import type { PromptService } from './promptService'
import { resolveSegmentRef } from './episodeService'
import { commitAll } from './workspaceService'
import {
  mergeLessons,
  normalizeLesson,
  readLessons,
  readSelfLearnEnabled,
  saveLessons,
  writeSelfLearnEnabled
} from './selfLearnLessons'

/** 复盘建议类型：提示词 / 参考图 / 参数 / 通用经验。 */
export const SELF_LEARN_TYPES = ['prompt', 'reference', 'params', 'rule'] as const
export type SelfLearnSuggestionType = (typeof SELF_LEARN_TYPES)[number]

export interface SelfLearnSuggestion {
  id: string
  type: SelfLearnSuggestionType
  title: string
  problem: string
  fix: string
  /** 仅 prompt 类型：完整修订版提示词 */
  revisedPrompt?: string
}

export interface SelfLearnState {
  enabled: boolean
  lessons: string[]
}

/** 参考图清单（来自 asset manifest；取不到时为空数组）。 */
export interface SelfLearnRef {
  order: number
  name: string
  path: string
  exists: boolean
  source: string
}

export interface SelfLearnAnalyzeInput {
  projectPath: string
  segmentNo: number
  /** 抽帧后的绝对路径（5 张） */
  frames: string[]
  prompt: string
  refs: SelfLearnRef[]
  storyboardText: string
  lessons: string[]
}

export interface SelfLearnUsage {
  provider?: string
  model?: string
  costAmount?: number
  costUnit?: string
}

export type SelfLearnAnalyzer = (input: SelfLearnAnalyzeInput) => Promise<
  | { ok: true; content: string; usage?: SelfLearnUsage }
  | { ok: false; error: unknown }
>

export interface SelfLearnReviewResult {
  segmentNo: number
  /** 项目内相对路径，可直接给 dc-media 预览 */
  frames: string[]
  summary: string
  suggestions: SelfLearnSuggestion[]
  reportFile: string
  durationSec: number
}

export interface SelfLearnApplyItem {
  id: string
  type: SelfLearnSuggestionType
  title: string
  /** applied=已生效 / manual=转人工提示 / recorded=仅记录 / skipped=跳过 */
  status: 'applied' | 'manual' | 'recorded' | 'skipped'
  detail?: string
}

export interface SelfLearnApplyResult {
  applied: SelfLearnApplyItem[]
  lessons: string[]
  /** prompt 类型应用后的最新版本号；未保存提示词时为 null */
  newRev: number | null
  manualNotes: string[]
  recordFile: string | null
}

export interface SelfLearnService {
  getState(input: { projectPath: string }): SelfLearnState
  setEnabled(input: { projectPath: string; enabled: boolean }): SelfLearnState
  review(input: {
    projectPath: string
    episodeId?: string
    segmentNo: number
    videoPath: string
    prompt: string
    analyze: SelfLearnAnalyzer
    /** 已知视频时长时跳过探测（测试/加速用） */
    durationSec?: number
  }): Promise<SelfLearnReviewResult>
  apply(input: {
    projectPath: string
    episodeId?: string
    segmentNo: number
    suggestions: SelfLearnSuggestion[]
    selectedIds: string[]
    savePrompt: boolean
  }): SelfLearnApplyResult
}

export interface SpawnChildLike {
  stdout?: { on(event: 'data', listener: (chunk: unknown) => void): unknown } | null
  stderr?: { on(event: 'data', listener: (chunk: unknown) => void): unknown } | null
  on(event: 'error', listener: (error: Error) => void): unknown
  on(event: 'close', listener: (code: number | null) => void): unknown
}

export type SpawnLike = (command: string, args: string[]) => SpawnChildLike

interface SpawnResult {
  code: number | null
  stdout: string
  stderr: string
  error?: string
}

/** 抽帧百分比：10% / 30% / 50% / 70% / 90%。 */
export const FRAME_PERCENTS = [10, 30, 50, 70, 90] as const

/** 给第 pct 个百分位抽一帧：返回秒数（保留 3 位小数，避免 ffmpeg 收到科学计数法）。 */
export function frameTimes(durationSec: number): { percent: number; atSec: number }[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw appError('validate', 'VALIDATION', '视频时长不合法，无法抽帧')
  }
  return FRAME_PERCENTS.map((percent) => ({
    percent,
    atSec: Number(((durationSec * percent) / 100).toFixed(3))
  }))
}

/** 单帧抽帧命令：-ss 放在 -i 前做快速定位，只写 1 帧 png。 */
export function extractFrameArgs(videoPath: string, atSec: number, outPath: string): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-ss',
    atSec.toFixed(3),
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-y',
    outPath
  ]
}

/** ffmpeg 路径：优先环境变量 DC_FFMPEG，否则走 PATH 的 ffmpeg。 */
export function resolveFfmpegPath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['DC_FFMPEG']
  return configured && configured.trim() ? configured.trim() : 'ffmpeg'
}

/** 解析 VLM 返回的复盘 JSON；坏 JSON / 缺 suggestions 直接报中文错误。 */
export function parseSelfLearnReview(content: string): {
  summary: string
  suggestions: Omit<SelfLearnSuggestion, 'id'>[]
} {
  const stripped = content
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim()
  const start = stripped.indexOf('{')
  const end = stripped.lastIndexOf('}')
  const payload = start >= 0 && end > start ? stripped.slice(start, end + 1) : stripped
  let value: unknown
  try {
    value = JSON.parse(payload)
  } catch (e) {
    throw appError(
      'run',
      'PROVIDER_ERROR',
      `AI 复盘返回不是有效 JSON：${e instanceof Error ? e.message : String(e)}`
    )
  }
  const raw = value as { summary?: unknown; suggestions?: unknown } | null
  if (!raw || typeof raw !== 'object') {
    throw appError('run', 'PROVIDER_ERROR', 'AI 复盘返回格式不对：应为 JSON 对象')
  }
  if (!Array.isArray(raw.suggestions)) {
    throw appError('run', 'PROVIDER_ERROR', 'AI 复盘返回缺少 suggestions 数组')
  }
  const summary = typeof raw.summary === 'string' ? raw.summary.trim() : ''
  const suggestions: Omit<SelfLearnSuggestion, 'id'>[] = []
  for (const item of raw.suggestions) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const rawType = row['type']
    const type = typeof rawType === 'string' ? SELF_LEARN_TYPES.find((t) => t === rawType) : undefined
    if (!type) continue
    const title = typeof row['title'] === 'string' ? row['title'].trim() : ''
    const problem = typeof row['problem'] === 'string' ? row['problem'].trim() : ''
    const fix = typeof row['fix'] === 'string' ? row['fix'].trim() : ''
    if (!title && !problem && !fix) continue
    const suggestion: Omit<SelfLearnSuggestion, 'id'> = { type, title, problem, fix }
    if (type === 'prompt') {
      const revised = typeof row['revisedPrompt'] === 'string' ? row['revisedPrompt'].trim() : ''
      if (revised) suggestion.revisedPrompt = revised
    }
    suggestions.push(suggestion)
  }
  return { summary, suggestions }
}

function runCommand(command: string, args: string[], spawnFn: SpawnLike): Promise<SpawnResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result: SpawnResult): void => {
      if (settled) return
      settled = true
      resolve({ ...result, stdout, stderr })
    }
    let child: SpawnChildLike
    try {
      child = spawnFn(command, args)
    } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', error: e instanceof Error ? e.message : String(e) })
      return
    }
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    child.on('error', (error) => finish({ code: null, stdout, stderr, error: error.message }))
    child.on('close', (code) => finish({ code, stdout, stderr }))
  })
}

function ffmpegMissing(error: string | undefined): ReturnType<typeof appError> {
  return appError(
    'local',
    'ENGINE_UNAVAILABLE',
    `找不到 ffmpeg：请把 DC_FFMPEG 指向 ffmpeg 可执行文件，或把 ffmpeg 加入 PATH${error ? `（${error}）` : ''}`
  )
}

function toRel(projectPath: string, absPath: string): string {
  return relative(projectPath, absPath).split(sep).join('/')
}

function padSegment(segmentNo: number): string {
  return `段${String(segmentNo).padStart(2, '0')}`
}

/** 复盘落盘目录：默认集用 质检/自学习/段NN，其他集加一层集目录避免同名覆盖。 */
function reviewDir(projectPath: string, segmentNo: number, fileTag: string | null): string {
  const base = join(projectPath, '质检', '自学习')
  return fileTag ? join(base, fileTag, padSegment(segmentNo)) : join(base, padSegment(segmentNo))
}

function storyboardTextOf(db: DatabaseSync, segmentId: string): string {
  const shots = db
    .prepare('SELECT no, dur_sec, size, camera, visual, line, speaker FROM shot WHERE segment_id = ? ORDER BY no')
    .all(segmentId) as {
    no: number
    dur_sec: number
    size: string | null
    camera: string | null
    visual: string
    line: string | null
    speaker: string | null
  }[]
  return shots
    .map((shot, index) => {
      const start = shots.slice(0, index).reduce((sum, s) => sum + Number(s.dur_sec), 0)
      const end = start + Number(shot.dur_sec)
      const dialogue = shot.line ? `｜${shot.speaker ?? '未知'}：${shot.line}` : ''
      return `镜${shot.no} ${start.toFixed(1)}–${end.toFixed(1)}s｜${shot.size ?? '中景'}｜${shot.camera ?? '固定'}｜${shot.visual}${dialogue}`
    })
    .join('\n')
}

function readJsonArray(file: string): Record<string, unknown>[] {
  if (!existsSync(file)) return []
  try {
    const value = JSON.parse(readFileSync(file, 'utf-8')) as unknown
    return Array.isArray(value) ? (value as Record<string, unknown>[]) : []
  } catch {
    return []
  }
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf-8')
}

export function createSelfLearnService(deps: {
  getDb: (path: string) => DatabaseSync | null
  /** prompt 类型建议应用时复用既有版本服务，旧版保留 */
  prompt?: Pick<PromptService, 'save'>
  /** 参考图清单来自 asset manifest；不可用时返回空 */
  referencesOf?: (input: {
    projectPath: string
    segmentNo: number
    episodeId?: string
  }) => SelfLearnRef[]
  spawn?: SpawnLike
  ffmpegPath?: string
  onUsage?: (input: {
    projectPath: string
    segmentNo: number
    provider?: string
    model?: string
    costAmount?: number
    costUnit?: string
  }) => void
}): SelfLearnService {
  const spawnFn: SpawnLike = deps.spawn ?? (spawn as unknown as SpawnLike)
  const ffmpeg = deps.ffmpegPath ?? resolveFfmpegPath()

  function requireDb(projectPath: string): DatabaseSync {
    const db = deps.getDb(projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  function stateOf(db: DatabaseSync): SelfLearnState {
    return { enabled: readSelfLearnEnabled(db), lessons: readLessons(db) }
  }

  async function probeDuration(videoPath: string): Promise<number> {
    const r = await runCommand(ffmpeg, ['-hide_banner', '-i', videoPath], spawnFn)
    const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(`${r.stderr}\n${r.stdout}`)
    if (!match) {
      if (r.error) throw ffmpegMissing(r.error)
      throw appError('run', 'PROVIDER_ERROR', `读取视频时长失败：${(r.stderr || r.stdout).slice(0, 200)}`)
    }
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
  }

  return {
    getState({ projectPath }) {
      return stateOf(requireDb(projectPath))
    },

    setEnabled({ projectPath, enabled }) {
      const db = requireDb(projectPath)
      writeSelfLearnEnabled(db, enabled)
      commitAll(projectPath, `[①设置] 自学习优化: ${enabled ? '开启' : '关闭'}`)
      return stateOf(db)
    },

    async review({ projectPath, episodeId, segmentNo, videoPath, prompt, analyze, durationSec }) {
      const db = requireDb(projectPath)
      if (!readSelfLearnEnabled(db)) {
        throw appError('validate', 'VALIDATION', '自学习优化未开启，不会自动看片复盘')
      }
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const videoAbs = isAbsolute(videoPath) ? videoPath : join(projectPath, videoPath)
      if (!existsSync(videoAbs)) {
        throw appError('validate', 'NOT_FOUND', `找不到本段成片：${videoPath}`)
      }
      const dir = reviewDir(projectPath, segmentNo, ref.fileTag)
      mkdirSync(dir, { recursive: true })
      const duration = durationSec !== undefined && durationSec > 0 ? durationSec : await probeDuration(videoAbs)
      const frames: string[] = []
      for (const frame of frameTimes(duration)) {
        const out = join(dir, `帧-${frame.percent}.png`)
        const r = await runCommand(ffmpeg, extractFrameArgs(videoAbs, frame.atSec, out), spawnFn)
        if (r.error) throw ffmpegMissing(r.error)
        if (r.code !== 0 || !existsSync(out)) {
          throw appError(
            'run',
            'PROVIDER_ERROR',
            `抽帧失败（${frame.percent}%）：${(r.stderr || r.stdout || 'ffmpeg 未输出').slice(0, 200)}`
          )
        }
        frames.push(out)
      }

      const lessons = readLessons(db)
      const refs = deps.referencesOf?.({ projectPath, segmentNo, ...(episodeId ? { episodeId } : {}) }) ?? []
      const storyboardText = storyboardTextOf(db, ref.id)
      const analyzed = await analyze({
        projectPath,
        segmentNo,
        frames,
        prompt,
        refs,
        storyboardText,
        lessons
      })
      if (!analyzed.ok) throw analyzed.error
      const parsed = parseSelfLearnReview(analyzed.content)
      const suggestions: SelfLearnSuggestion[] = parsed.suggestions.map((item, index) => ({
        ...item,
        id: `sg-${index + 1}`
      }))
      const reportFile = join(dir, '复盘.json')
      writeJson(reportFile, {
        at: new Date().toISOString(),
        segmentNo,
        videoPath: toRel(projectPath, videoAbs),
        durationSec: Number(duration.toFixed(3)),
        frames: frames.map((frame) => toRel(projectPath, frame)),
        prompt,
        refs,
        storyboardText,
        summary: parsed.summary,
        suggestions
      })
      commitAll(projectPath, `[⑦质检] 自学习复盘: 第 ${ref.episodeNo} 集第 ${segmentNo} 段 ${suggestions.length} 条建议`)
      if (analyzed.usage) {
        deps.onUsage?.({
          projectPath,
          segmentNo,
          ...(analyzed.usage.provider ? { provider: analyzed.usage.provider } : {}),
          ...(analyzed.usage.model ? { model: analyzed.usage.model } : {}),
          ...(analyzed.usage.costAmount !== undefined ? { costAmount: analyzed.usage.costAmount } : {}),
          ...(analyzed.usage.costUnit ? { costUnit: analyzed.usage.costUnit } : {})
        })
      }
      return {
        segmentNo,
        frames: frames.map((frame) => toRel(projectPath, frame)),
        summary: parsed.summary,
        suggestions,
        reportFile: toRel(projectPath, reportFile),
        durationSec: Number(duration.toFixed(3))
      }
    },

    apply({ projectPath, episodeId, segmentNo, suggestions, selectedIds, savePrompt }) {
      const db = requireDb(projectPath)
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const selected = new Set(selectedIds)
      const lessonsBefore = readLessons(db)
      if (selected.size === 0) {
        return { applied: [], lessons: lessonsBefore, newRev: null, manualNotes: [], recordFile: null }
      }

      const dir = reviewDir(projectPath, segmentNo, ref.fileTag)
      mkdirSync(dir, { recursive: true })
      const applied: SelfLearnApplyItem[] = []
      const manualNotes: string[] = []
      let lessons = lessonsBefore
      let newRev: number | null = null

      for (const suggestion of suggestions) {
        if (!selected.has(suggestion.id)) continue
        if (suggestion.type === 'prompt') {
          if (!savePrompt) {
            applied.push({
              id: suggestion.id,
              type: suggestion.type,
              title: suggestion.title,
              status: 'skipped',
              detail: '未勾选保存提示词'
            })
            continue
          }
          const text = (suggestion.revisedPrompt ?? '').trim()
          if (!text) {
            applied.push({
              id: suggestion.id,
              type: suggestion.type,
              title: suggestion.title,
              status: 'skipped',
              detail: '建议里没有完整修订提示词'
            })
            continue
          }
          if (text.includes('{{')) {
            throw appError('validate', 'VALIDATION', '修订提示词含未替换变量 {{ }}，已拒绝应用')
          }
          if (!deps.prompt) {
            throw appError('local', 'NOT_IMPLEMENTED', '提示词服务未接入，无法保存新版本')
          }
          const saved = deps.prompt.save({ projectPath, ...(episodeId ? { episodeId } : {}), no: segmentNo, text })
          newRev = saved.rev
          applied.push({
            id: suggestion.id,
            type: suggestion.type,
            title: suggestion.title,
            status: 'applied',
            detail: `已存为新版本 rev${saved.rev}（旧版保留）`
          })
          continue
        }

        if (suggestion.type === 'rule') {
          const rule = normalizeLesson(suggestion.fix || suggestion.title)
          if (!rule) {
            applied.push({
              id: suggestion.id,
              type: suggestion.type,
              title: suggestion.title,
              status: 'skipped',
              detail: '经验内容为空'
            })
            continue
          }
          const merged = mergeLessons(lessons, [rule])
          if (merged.length === lessons.length) {
            applied.push({
              id: suggestion.id,
              type: suggestion.type,
              title: suggestion.title,
              status: 'applied',
              detail: '已在优化经验中，跳过重复'
            })
            continue
          }
          lessons = merged
          applied.push({
            id: suggestion.id,
            type: suggestion.type,
            title: suggestion.title,
            status: 'applied',
            detail: '已加入本项目优化经验'
          })
          continue
        }

        if (suggestion.type === 'reference') {
          const note = `${suggestion.title || '参考图建议'}：${suggestion.fix || suggestion.problem}`.trim()
          manualNotes.push(note)
          applied.push({
            id: suggestion.id,
            type: suggestion.type,
            title: suggestion.title,
            status: 'manual',
            detail: '已写入人工提示；参考图本段未被修改，请到资产页处理'
          })
          continue
        }

        // params：只记录，坚决不偷偷改时长/画幅/参考图张数
        applied.push({
          id: suggestion.id,
          type: suggestion.type,
          title: suggestion.title,
          status: 'recorded',
          detail: '参数建议仅记录，未改本段参数'
        })
      }

      if (lessons.length !== lessonsBefore.length) {
        lessons = saveLessons(db, lessons)
      }

      if (manualNotes.length > 0) {
        const notesFile = join(dir, '人工提示.json')
        const existing = readJsonArray(notesFile)
        const at = new Date().toISOString()
        for (const note of manualNotes) {
          if (existing.some((row) => String(row['note'] ?? '') === note)) continue
          existing.push({ at, segmentNo, note })
        }
        writeJson(notesFile, existing)
      }

      let recordFile: string | null = null
      if (applied.length > 0) {
        recordFile = join(dir, '应用记录.json')
        const history = readJsonArray(recordFile)
        history.unshift({ at: new Date().toISOString(), segmentNo, savePrompt, applied })
        writeJson(recordFile, history.slice(0, 50))
        commitAll(projectPath, `[④提示词] 自学习应用: 第 ${ref.episodeNo} 集第 ${segmentNo} 段 ${applied.length} 条`)
      }

      return {
        applied,
        lessons,
        newRev,
        manualNotes,
        recordFile: recordFile ? toRel(projectPath, recordFile) : null
      }
    }
  }
}
