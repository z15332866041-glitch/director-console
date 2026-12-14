import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  appError,
  genreOrDefault,
  PROMPT_LEVEL_LABELS,
  promptLevelOrDefault,
  ScriptStructuredSchema
} from '@dc/contracts'
import type { PromptLevel, SegmentGenre } from '@dc/contracts'
import { checkConsistency, diffLines, renderPrompt, resolveLineKind } from '@dc/core'
import type { ConsistencyIssue, DiffLine } from '@dc/core'
import { currentProjectId, episodeFileTag, isDefaultEpisode, resolveEpisode, resolveSegmentRef } from './episodeService'
import {
  boardEnabledShotIds,
  dialogueText as sharedDialogueText,
  narratorAliasesOf,
  remainingShots,
  segmentShotPlan,
  shotListText as sharedShotListText
} from './segmentShots'
import type { ShotRow } from './segmentShots'
import type { LlmLike } from './scriptService'
import { buildVisualRewriteRequest, isInfoflowStyle, parseVisualRewrite } from './visualRewrite'
import {
  buildCameraHeaderLine,
  buildH3EnglishSkeletonRequest,
  cameraToEnglish,
  countWordEn,
  normalizeToEnglishQuotes,
  parseH3EnglishSkeleton,
  sanitizeEnglishAction,
  sanitizeEnglishSoundscape,
  sanitizeEnglishVoiceDesc,
  shotSizeToEnglish
} from './h3EnglishSkeleton'
import type { H3EnglishSkeletonResult } from './h3EnglishSkeleton'
import { appendLessons, readLessons } from './selfLearnLessons'
import { cameraThreePiece } from './cameraMotion'

export interface StyleInfo {
  id: string
  displayName: string
  version: string
  model?: string
}

/** 旁白 / 心声后期自行 TTS 配音文案条目（视频本身只生画面，不出人声）。 */
export interface PromptTtsLine {
  shotNo: number
  startSec: number
  endSec: number
  kind: 'vo' | 'inner'
  speaker: string
  text: string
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
  /** 本段抽离出来的旁白 / 心声文案（视频纯画面不生成人声，供用户自行 TTS 配音） */
  ttsLines: PromptTtsLine[]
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
  listFeedback(input: { projectPath: string; episodeId?: string; limit?: number }): RerunFeedbackRow[]
}

/** 参考图（按 manifest 顺序）：kind 用于决定 Subject 行与保留标记。 */
export interface PromptRefInfo {
  order: number
  kind: string
  name: string
  features: Record<string, unknown>
}

/** 参与本段的参考音色（按检索顺序给 <Audio m> 编号）。 */
export interface PromptAudioRef {
  characterName: string
}

const BLACKLIST_WORDS = ['电影', '电视剧', '短剧', '预告片'] as const

/**
 * 生成结果黑名单过滤：把「电影 / 电视剧 / 短剧 / 预告片」替换成「写实质感」，
 * 但跳过 <d>...</d> 内的台词原文（台词内容不得被改写）。
 */
export function applyBlacklist(text: string): string {
  // 用捕获组保留台词片段，只对非台词片段做替换
  return text
    .split(/(<d>[\s\S]*?<\/d>)/g)
    .map((part) => {
      if (part.startsWith('<d>')) return part
      let out = part
      for (const word of BLACKLIST_WORDS) out = out.split(word).join('写实质感')
      return out
    })
    .join('')
}

function refKindLabel(kind: string): string {
  if (kind === 'scene') return '场景'
  if (kind === 'character') return '角色'
  if (kind === 'prop') return '道具'
  return '资产'
}

function normalizeRefKind(kind: string | undefined): 'scene' | 'character' | 'prop' | 'other' {
  return kind === 'scene' || kind === 'character' || kind === 'prop' ? kind : 'other'
}

/** 去掉句尾标点，避免拼接时出现「。。」。 */
function trimSentence(value: string | null | undefined): string {
  return String(value ?? '')
    .trim()
    .replace(/[。．.；;，,、\s]+$/g, '')
    .trim()
}

/** 起止秒：整数不带小数，其余保留至多三位。 */
function fmtSec(value: number): string {
  const n = Number.isFinite(value) ? value : 0
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(3)))
}

/** 切点时间码：4 -> 00:04.000，7.5 -> 00:07.500。 */
function fmtTimecode(sec: number): string {
  const total = Math.max(0, Number.isFinite(sec) ? sec : 0)
  const minutes = Math.floor(total / 60)
  const seconds = total - minutes * 60
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(3).padStart(6, '0')}`
}

type RenderShotRow = ShotRow & { tone?: string; establishVisual?: string }

/** 判断该镜头是否为「不露脸/仅手部入画」类画面（仍使用角色本人音色，但改为画外口播，不强迫对口型）。 */
const OFF_CAMERA_VISUAL_RE = /不露脸|仅手部|只露手|手部入画|纯手部|仅拍手|只拍手|无露脸/

/**
 * 推导台词说话语气与动词（用于 `(S1) {语气与动词} <d>[Chinese] ...`）：
 * - 优先使用档位 LLM 重写产出的 explicitTone；
 * - 信息流推销模板（minimax-h3-infoflow）自动按钩子/卖点/价格/催单匹配高能量推销语气；
 * - 短剧模板按标点与画面神态推导自然情绪，彻底告别一刀切「平静说」；
 * - 纯手部/不露脸特写镜头自动前置「画外」，保留主播本人音色且不强迫画人脸。
 */
function spokenDeliveryOf(input: {
  lineKind: string | null | undefined
  line: string
  visual: string
  styleId: string
  explicitTone?: string | null
}): string {
  const infoflow = isInfoflowStyle(input.styleId)
  const offCamera = input.lineKind === 'vo' || OFF_CAMERA_VISUAL_RE.test(input.visual)
  const prefixOff = (text: string): string => (offCamera && !text.startsWith('画外') ? `画外${text}` : text)
  const rawTone = (input.explicitTone ?? '').trim()
  if (rawTone) {
    let tone = rawTone.replace(/^[，,、\s]+|[，,、。\s]+$/g, '')
    if (input.lineKind === 'inner') {
      if (!tone.startsWith('画外')) {
        // tone 本身已含「低声/轻声/压低/声音不高/低沉」等词时不再叠加「低声」，避免拼出「画外低声声音压低」语病
        const alreadyLow = /低声|轻声|压低|声音不高|低沉|微弱|默念|自语/.test(tone)
        tone = alreadyLow ? `画外、${tone}` : `画外低声、${tone}`
      }
      tone = tone.replace(/、{2,}/g, '、').replace(/[地说喊问讲道]+$/, '')
      return tone.replace(/内心独白|默念|心想|自语$/, '').replace(/[地、，]+$/, '') || '画外低声'
    }
    if (input.lineKind === 'vo') {
      tone = prefixOff(tone).replace(/、{2,}/g, '、').replace(/[地说喊问讲道]+$/, '')
      return tone.replace(/旁白叙述|旁白|叙述|讲述$/, '').replace(/[地、，]+$/, '') || '画外清晰自然'
    }
    tone = prefixOff(tone).replace(/、{2,}/g, '、').replace(/的$/, '地')
    // 「带笑/含笑」不是说话动词，必须补「说」；只对真正表达发声的结尾动词免补
    return /[说喊问念叹叫道出报讲答聊读播]$/.test(tone) ? tone : `${tone}说`
  }
  if (input.lineKind === 'vo') {
    return infoflow ? '画外语速紧凑、热情有力' : '画外清晰自然'
  }
  if (input.lineKind === 'inner') return '画外低声'

  const line = input.line.trim()
  const visual = input.visual.trim()
  if (infoflow) {
    if (/天塌了|家人们|注意看|千万别|出大事|疯了|炸了|别滑走|救命|没想到/.test(line)) {
      return prefixOff('震惊高亢、语速急促地喊')
    }
    if (/只要|块钱|块一|立省|半价|折|白菜价|抄底|免单|买一送|到手/.test(line)) {
      return prefixOff('先稳住原价锚点再抬高声调、重音干脆地喊出')
    }
    if (/原价|平时|超市卖|以前|外面卖/.test(line)) {
      return prefixOff('语速紧凑、刻意压重音说')
    }
    if (/快来|抢购|赶紧|立刻|马上|左下角|点击|手慢无|限量|旁边|门口|冲/.test(line)) {
      return prefixOff('满脸笑意、热情上扬地催单说')
    }
    if (/活动|联合|抖音|福利|特惠|限时|清仓|团购|直播/.test(line)) {
      return prefixOff('语速加快、兴奋热情地报喜说')
    }
    if (/[！!]/.test(line)) return prefixOff('热情高亢、语速利落地说')
    if (/[？?]/.test(line)) return prefixOff('尾音上扬、热络互动地问')
    return prefixOff('语速紧凑、热情有力地说')
  }

  if (/[！!]/.test(line)) {
    if (/怒|吼|瞪|拍|砸|冲|咬牙|厉声/.test(visual)) return prefixOff('情绪激动、语调拔高地喊')
    return prefixOff('情绪饱满、语调上扬地说')
  }
  if (/[？?]/.test(line)) return prefixOff('带着疑问自然问')
  if (/低声|轻声|耳语|叹气|压低/.test(visual)) return prefixOff('放轻声音说')
  if (/笑|弯起|勾唇|眉眼弯/.test(visual)) return prefixOff('带着笑意自然说')
  if (/哭|泪|红了眼|哽咽|发颤/.test(visual)) return prefixOff('声音微颤、压着情绪说')
  return prefixOff('自然地说')
}

/** 从角色表和资产表构建「别名/原名 → 规范角色名」映射，避免 王春花 / 春姐 拆成两个说话人 S1/S2。 */
function buildCharacterAliasMap(db: DatabaseSync): Map<string, string> {
  const map = new Map<string, string>()
  const ingest = (canonical: string, aliasesRaw: string | null): void => {
    const key = canonical.trim()
    if (!key) return
    if (!map.has(key)) map.set(key, key)
    if (!aliasesRaw) return
    try {
      const parsed = JSON.parse(aliasesRaw) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const alias = String(item ?? '').trim()
          if (alias && !map.has(alias)) map.set(alias, key)
        }
      }
    } catch {
      /* 忽略异常 JSON */
    }
  }
  try {
    const rows = db.prepare('SELECT name, aliases FROM character').all() as {
      name: string
      aliases: string | null
    }[]
    for (const row of rows) ingest(String(row.name ?? ''), row.aliases)
  } catch {
    /* 兼容未建 character 表的极简测试库 */
  }
  try {
    const rows = db.prepare("SELECT name, aliases FROM asset WHERE kind = 'character'").all() as {
      name: string
      aliases: string | null
    }[]
    for (const row of rows) ingest(String(row.name ?? ''), row.aliases)
  } catch {
    /* 兼容未建 asset 表的极简测试库 */
  }
  return map
}

/**
 * 清理会诱发 MiniMax-H3 念出提示词或自发哼歌的污染词（对齐信息流批量工作台 H3 卫生规范）：
 * - 视觉字段中若混入「语速飞快 / 声音清脆 / 节奏干脆流畅 / 禁止叠化」等声音/剪辑元术语，H3 极易在人声空隙把它们直接念出来；
 * - 视觉字段中若混入「背景音乐轻轻放着 / 轻音乐 / BGM」，H3 会在静音镜头自发唱出乱码女声。
 */
export function sanitizeH3VisualText(raw: string | null | undefined): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  return text
    .replace(
      /(?:语速(?:飞快|极快|很快|极紧|紧凑|偏快|加快|利落|缓慢|极慢|放慢)|声音(?:清脆|低沉|沙哑|洪亮|轻柔|压低|微弱|温柔|柔和))[，,、；;。]*/g,
      ''
    )
    .replace(/[^，,；;。]*(?:背景轻音乐|背景音乐|轻音乐|BGM|配乐|纯音乐)[^，,；;。]*[，,；;。]*/gi, '')
    .replace(/(?:节奏(?:干脆流畅|紧凑明快|偏快利落)|禁止叠化|禁止淡入淡出|不要叠化|不叠化)[，,、；;。]*/g, '')
    .replace(/([，,、；;])\s*[，,、；;]+/g, '$1')
    .replace(/^[，,、；;。\s]+/, '')
    .replace(/[。．.；;，,、\s]+$/g, '')
    .trim()
}

/** 过滤音效字段中的音乐/BGM/歌声词条，防止 H3 在无对白段落自发哼唱。 */
export function sanitizeSoundCue(raw: string | null | undefined): string {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  const parts = text
    .split(/[、，,；;。]+/)
    .map((p) => p.trim())
    .filter((p) => p && !/轻音乐|背景音乐|音乐|BGM|配乐|伴奏|歌声|旋律|哼唱/i.test(p))
  return parts.join('、')
}

/** 按自然标点截断 summary 分句，避免在半个词处硬切出「一副催」「手掌顺势指」。 */
function compactVisualClause(visual: string, maxLen = 46): string {
  const clean = sanitizeH3VisualText(visual) || trimSentence(visual)
  if (!clean) return ''
  const firstSent = clean.split(/[；;。]/)[0]?.trim() || clean
  if (firstSent.length <= maxLen) return firstSent
  const parts = firstSent.split(/[，,、]/).map((p) => p.trim()).filter(Boolean)
  let acc = ''
  for (const part of parts) {
    const next = acc ? `${acc}，${part}` : part
    if (next.length > maxLen) break
    acc = next
  }
  return acc || firstSent.slice(0, maxLen)
}

/** 顺序子序列判断：用于多场景段落将 scene_index 对应到具体场景参考图。 */
function sceneNameMatches(a: string, b: string): boolean {
  const x = a.trim()
  const y = b.trim()
  if (!x || !y) return false
  if (x === y || x.includes(y) || y.includes(x)) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length < 3) return false
  let i = 0
  for (let j = 0; j < long.length && i < short.length; j++) {
    if (short[i] === long[j]) i++
  }
  return i === short.length
}

export function createPromptService(deps: {
  getDb: (path: string) => DatabaseSync | null
  templatesDir: string
  /** 按 manifest 顺序给出本段参考图（场景→角色→道具）；不传时从库内做最小兜底。 */
  referencesFor?: (input: { projectPath: string; segmentNo: number; episodeId?: string }) => PromptRefInfo[]
  /** 本段参与的音色参考，按 <Audio m> 顺序返回角色名。 */
  audioRefsFor?: (input: { projectPath: string; segmentNo: number; episodeId?: string }) => PromptAudioRef[]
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
    // 新版六段式用 <d>[Chinese] 台词</d> 承载台词：逐句核对原文仍在，避免顺手删台词。
    const dialoguePattern = /<d>(?:\[[^\]]*\])?\s*([\s\S]*?)<\/d>/g
    let captured: RegExpExecArray | null
    while ((captured = dialoguePattern.exec(before))) {
      const dialogue = captured[1]!.trim()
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

  function rerunEditSystem(ctx: SegmentContext, styleId?: string): string {
    const level = PROMPT_LEVEL_LABELS[ctx.effectiveLevel]
    const genre = ctx.genre === 'action' ? '武戏（打斗/追逐/身体冲突）' : '文戏（对话/情绪/日常）'
    const h3V2Rules =
      styleId === 'minimax-h3'
        ? `
- 【MiniMax H3 V3 英文骨架铁律（绝不可破坏）】：
  1. <d>[Chinese] ...</d> 以外的全部正文必须保持纯英文（仅画面印刷字可放英文双引号如 "连廊"）。
  2. <d> 前只留 At 00:XX.XXX (S1) says:，<d> 后只留 Then she/he closes her/his mouth.，严禁添加任何语气/情绪/声音词。
  3. summary 严禁写剧情梗概和音频否定句（no narration / 没有旁白）；声音描述只写在 subject_definitions 的 Voice: 字段。
  4. 镜头内保留出镜人限定（允许安全的英文画面否定如 her face is not in frame）、场景地标、道具同一性与起始状态。
  5. overall_soundscape 只写英文物理环境声，严禁出现 voice/speech/人声/music；non_diegetic_music 保持 N/A。`
        : ''
    return `你是短剧视频提示词编辑。只改与用户「不满意 / 希望改成」直接相关的句子，其余原样保留。
硬约束：
- 台词标注（开口 / 画外 / 内心独白）与台词原文必须原样保留，不得删除、改写或新增台词。
- 参考图职责与编号（@图片N / 图片N / <Picture N> / <Audio N>）必须保留。
- 当前表演档位：${level}；当前剧情类型：${genre}，保持原有档位风格与武戏写法。${h3V2Rules}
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

  /** 从一段的镜头列表里抽离所有旁白（vo）与心声（inner）文案及起止时间码，供后期自行 TTS 配音。 */
  function extractTtsLines(shots: readonly ShotRow[], narratorAliases: readonly string[]): PromptTtsLine[] {
    const out: PromptTtsLine[] = []
    let cursor = 0
    for (const shot of shots) {
      const dur = Math.max(0, Number(shot.dur_sec) || 0)
      const startSec = Number(cursor.toFixed(1))
      const endSec = Number((cursor + dur).toFixed(1))
      cursor += dur
      const text = (shot.line ?? '').trim()
      if (!text) continue
      const kind = resolveLineKind({ speaker: shot.speaker, text, kind: shot.line_kind }, narratorAliases)
      if (kind !== 'vo' && kind !== 'inner') continue
      out.push({
        shotNo: Number(shot.no),
        startSec,
        endSec,
        kind,
        speaker: (shot.speaker ?? '').trim() || (kind === 'vo' ? '旁白' : '角色'),
        text
      })
    }
    return out
  }

  /** 将当前集所有段的旁白 / 心声配音文案同步落盘为 Markdown，方便后期一键导入 TTS。 */
  function writeTtsScriptFile(db: DatabaseSync, projectPath: string, episodeId?: string): string | null {
    const episode = resolveEpisode(db, episodeId)
    if (!episode) return null
    const segRows = db
      .prepare('SELECT id, no FROM segment WHERE (episode_id = ? OR episode_id IS NULL) ORDER BY no')
      .all(episode.id) as { id: string; no: number }[]
    const narratorAliases = narratorAliasesOf(db)
    const blocks: string[] = []
    let totalLines = 0
    for (const seg of segRows) {
      const shots = shotRowsOf(db, String(seg.id))
      const tts = extractTtsLines(shots, narratorAliases)
      if (tts.length === 0) continue
      blocks.push(`## 第 ${String(seg.no).padStart(2, '0')} 段`)
      for (const item of tts) {
        totalLines++
        const label = item.kind === 'vo' ? '旁白' : `心声·${item.speaker}`
        blocks.push(`- [镜${item.shotNo} · ${fmtSec(item.startSec)}–${fmtSec(item.endSec)}s · ${label}] ${item.text}`)
      }
      blocks.push('')
    }
    if (totalLines === 0) return null
    const dir = promptDir(projectPath, episodeFileTag(db, episode))
    const file = join(dir, '旁白心声-TTS配音文案.md')
    const header = [
      '# 旁白 / 心声 — 后期 TTS 配音文案清单',
      '',
      '> 说明：本片所有「旁白（vo）」与「心声（inner）」镜头均采用**纯画面出片（不向视频模型传人声、不写台词标签）**，彻底杜绝配角抢口型与乱码人声；以下为需自行 TTS 配音的完整文案与段内时间点。',
      '',
      `- 共 ${totalLines} 条配音文案`,
      ''
    ]
    writeFileSync(file, [...header, ...blocks].join('\n'), 'utf-8')
    return file
  }

  function promptSegmentView(db: DatabaseSync, no: number, episodeId?: string): PromptSegment {
    const ctx = segmentContext(db, no, episodeId)
    const row = db
      .prepare('SELECT text, rev, style_id, created_by FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
      .get(ctx.id) as { text: string; rev: number; style_id: string; created_by: string } | undefined
    const revs = (
      db.prepare('SELECT rev FROM prompt_rev WHERE segment_id = ? ORDER BY rev').all(ctx.id) as { rev: number }[]
    ).map((item) => Number(item.rev))
    const ttsLines = extractTtsLines(shotRowsOf(db, ctx.id), narratorAliasesOf(db))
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
      revs,
      ttsLines
    }
  }

  interface RenderContext {
    db: DatabaseSync
    projectPath: string
    episodeId: string
    episodeNo: number
    fileTag: string | null
    projectId: string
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
    const narratorAliases = narratorAliasesOf(db)
    const styleVersion = String(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf-8'))['version'] ?? '?')
    const projectId = currentProjectId(db) ?? ''
    // 已开启分镜图的镜头已经从本段剥离：渲染时按剩余镜头重算段容器时长，
    // 让「时长预算/内容窗」和 shotList 与实际整段生成一致。
    for (const seg of segs) {
      const plan = segmentShotPlan(db, String(seg['id']), projectId)
      if (!plan.timing) continue
      seg['requested_sec'] = plan.timing.requestedSec
      seg['actual_sec'] = plan.timing.actualSec
      seg['frames'] = plan.timing.frames
      seg['content_sec'] = plan.timing.contentSec
      seg['lead_in_sec'] = plan.timing.leadInSec
      seg['tail_out_sec'] = plan.timing.tailOutSec
    }
    return {
      db,
      projectId,
      projectPath: input.projectPath,
      episodeId: episode.id,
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
    return sharedShotListText(shots, narratorAliases)
  }

  function dialogueText(shots: ShotRow[], narratorAliases: string[]): string {
    return sharedDialogueText(shots, narratorAliases)
  }

  function parseFeatures(raw: unknown): Record<string, unknown> {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
    if (typeof raw === 'string') {
      try {
        const value = JSON.parse(raw) as unknown
        return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
      } catch {
        return {}
      }
    }
    return {}
  }

  /** 无 referencesFor 注入时的最小兜底：场景 + 台词说话人（不猜道具）。 */
  function fallbackRefs(ctx: RenderContext, seg: Record<string, unknown>, shots: ShotRow[]): PromptRefInfo[] {
    const out: PromptRefInfo[] = []
    const featuresOf = (kind: string, name: string): Record<string, unknown> | undefined => {
      const row = ctx.db
        .prepare('SELECT features FROM asset WHERE kind = ? AND name = ? ORDER BY rowid LIMIT 1')
        .get(kind, name) as { features: string } | undefined
      return row ? parseFeatures(row.features) : undefined
    }
    const sceneName = String(seg['scene'] ?? '').trim()
    if (sceneName) {
      const features = featuresOf('scene', sceneName)
      if (features) out.push({ order: out.length + 1, kind: 'scene', name: sceneName, features })
    }
    const seen = new Set<string>()
    for (const shot of shots) {
      const name = (shot.speaker ?? '').trim()
      if (!name || name === '未知' || name === '旁白' || seen.has(name)) continue
      const features = featuresOf('character', name)
      if (!features) continue
      seen.add(name)
      out.push({ order: out.length + 1, kind: 'character', name, features })
    }
    return out
  }

  /** 无 audioRefsFor 注入时的兜底：按镜头顺序取有音色样本的说话人。 */
  function fallbackAudio(ctx: RenderContext, shots: ShotRow[]): PromptAudioRef[] {
    let voiced = new Set<string>()
    try {
      const rows = ctx.db
        .prepare('SELECT character_id FROM voice_profile WHERE sample_path IS NOT NULL')
        .all() as { character_id: string }[]
      voiced = new Set(rows.map((row) => String(row.character_id)))
    } catch {
      voiced = new Set()
    }
    const seen = new Set<string>()
    const out: PromptAudioRef[] = []
    for (const shot of shots) {
      if (!shot.line?.trim()) continue
      const kind = resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, ctx.narratorAliases)
      // 终极版音画解耦：旁白（vo）与心声（inner）不分配视频参考音频
      if (kind === 'vo' || kind === 'inner') continue
      const name = (shot.speaker ?? '').trim()
      if (!name || name === '未知' || name === '旁白' || seen.has(name) || !voiced.has(name)) continue
      seen.add(name)
      out.push({ characterName: name })
    }
    return out
  }

  function characterAppearanceOf(ctx: RenderContext, name: string): string {
    try {
      const row = ctx.db.prepare('SELECT appearance FROM character WHERE name = ? LIMIT 1').get(name) as
        | { appearance: string | null }
        | undefined
      return trimSentence(row?.appearance ?? '')
    } catch {
      return ''
    }
  }

  function characterVoicePromptOf(ctx: RenderContext, name: string): string {
    try {
      const vp = ctx.db
        .prepare('SELECT design_prompt FROM voice_profile WHERE character_id = ? AND design_prompt IS NOT NULL ORDER BY rowid DESC LIMIT 1')
        .get(name) as { design_prompt: string | null } | undefined
      if (vp?.design_prompt?.trim()) return trimSentence(vp.design_prompt)
    } catch {
      /* 兼容极简测试库 */
    }
    try {
      const ch = ctx.db
        .prepare('SELECT voice_prompt FROM character WHERE name = ? AND voice_prompt IS NOT NULL LIMIT 1')
        .get(name) as { voice_prompt: string | null } | undefined
      if (ch?.voice_prompt?.trim()) return trimSentence(ch.voice_prompt)
    } catch {
      /* 兼容极简测试库 */
    }
    return ''
  }

  function formatEnglishList(items: string[]): string {
    if (items.length === 0) return ''
    if (items.length === 1) return items[0]!
    if (items.length === 2) return `${items[0]} and ${items[1]}`
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`
  }

  function resolveSixSegmentPlan(ctx: RenderContext, seg: Record<string, unknown>, shots: RenderShotRow[]) {
    const aliasMap = buildCharacterAliasMap(ctx.db)
    const canonicalName = (raw: string | null | undefined): string => {
      const key = String(raw ?? '').trim()
      return key ? (aliasMap.get(key) ?? key) : ''
    }

    const refInput = { projectPath: ctx.projectPath, segmentNo: Number(seg['no']), episodeId: ctx.episodeId }
    let refs: PromptRefInfo[]
    if (deps.referencesFor) {
      try {
        refs = deps.referencesFor(refInput)
      } catch {
        refs = fallbackRefs(ctx, seg, shots)
      }
    } else {
      refs = fallbackRefs(ctx, seg, shots)
    }
    refs = refs.map((ref, index) => ({ ...ref, kind: normalizeRefKind(ref.kind), order: index + 1 }))

    const characters = refs.filter((ref) => ref.kind === 'character')
    const sceneRefs = refs.filter((ref) => ref.kind === 'scene')
    const primarySceneRef = sceneRefs[0] ?? null
    const props = refs.filter((ref) => ref.kind === 'prop')

    const nonNarratorSpeakers = [
      ...new Set(
        shots
          .map((shot) => canonicalName(shot.speaker))
          .filter((name) => name && name !== '未知' && name !== '旁白')
      )
    ]
    if (characters.length === 1 && nonNarratorSpeakers.length === 1) {
      const charRefName = characters[0]!.name.trim()
      const charCanon = canonicalName(charRefName)
      const onlySpeaker = nonNarratorSpeakers[0]!
      if (charCanon && charCanon !== onlySpeaker) {
        aliasMap.set(charRefName, onlySpeaker)
        aliasMap.set(charCanon, onlySpeaker)
      }
    }

    let audioNames: string[]
    if (deps.audioRefsFor) {
      try {
        audioNames = deps.audioRefsFor(refInput).map((item) => item.characterName)
      } catch {
        audioNames = fallbackAudio(ctx, shots).map((item) => item.characterName)
      }
    } else {
      audioNames = fallbackAudio(ctx, shots).map((item) => item.characterName)
    }
    const audioOrder = new Map<string, number>()
    for (const name of audioNames) {
      const key = canonicalName(name)
      if (key && !audioOrder.has(key)) audioOrder.set(key, audioOrder.size + 1)
    }

    // 终极版音画解耦：只有真正开口说 dialogue 的角色才分配 (S1)/(S2) 与 <Audio N>；旁白(vo)/心声(inner)留给后期 TTS。
    const speakingCanons = new Set<string>()
    let hasOnCameraDialogue = false
    for (const shot of shots) {
      if (!shot.line?.trim()) continue
      const kind = resolveLineKind(
        { speaker: shot.speaker, text: shot.line, kind: shot.line_kind },
        ctx.narratorAliases
      )
      if (kind === 'inner' || kind === 'vo') continue
      const canonSpeaker = canonicalName(shot.speaker)
      if (canonSpeaker && canonSpeaker !== '未知') speakingCanons.add(canonSpeaker)
      hasOnCameraDialogue = true
    }

    for (const owner of [...audioOrder.keys()]) {
      if (!speakingCanons.has(owner)) audioOrder.delete(owner)
    }
    if (audioOrder.size > 0) {
      const entries = [...audioOrder.keys()]
      audioOrder.clear()
      entries.forEach((owner, idx) => audioOrder.set(owner, idx + 1))
    }

    const speakerNo = new Map<string, number>()
    let speakerCounter = 0
    const ensureSpeaker = (name: string): number => {
      const key = canonicalName(name)
      const existing = speakerNo.get(key)
      if (existing !== undefined) return existing
      const next = ++speakerCounter
      speakerNo.set(key, next)
      return next
    }
    for (const character of characters) {
      const canon = canonicalName(character.name)
      if (speakingCanons.has(canon) || audioOrder.has(canon)) ensureSpeaker(canon)
    }
    for (const shot of shots) {
      if (!shot.line?.trim()) continue
      const kind = resolveLineKind(
        { speaker: shot.speaker, text: shot.line, kind: shot.line_kind },
        ctx.narratorAliases
      )
      if (kind === 'inner' || kind === 'vo') continue
      const name = canonicalName(shot.speaker)
      if (name && name !== '未知') ensureSpeaker(name)
    }

    const genderOfCharacter = (canon: string, fallbackName = ''): 'female' | 'male' => {
      const charRef = characters.find((c) => canonicalName(c.name) === canon)
      const hintText = `${charRef?.name ?? fallbackName} ${canon} ${characterAppearanceOf(ctx, canon)} ${promptTextOf(charRef?.features ?? {})} ${characterVoicePromptOf(ctx, canon)}`
      return /女|姐|妹|妈|奶|姑|姨|她|波波头|长发|裙|阿姨|少女|女士|兰|梅|芳|敏|霞|丽|娜|婷|燕|娟|红|静|琳|雪|倩|琴|凤|英|莹|娇|妮|瑶|琪|璐|雯|晴|洁|慧|秀|珍|莲|翠|萍|莉|蓉|薇|茹|蕾|馨|怡|欣|雅|婉|晚/.test(
        hintText
      )
        ? 'female'
        : 'male'
    }

    let scriptScenes: { name: string; prompt?: string }[] = []
    try {
      const row = ctx.db
        .prepare(
          'SELECT structured FROM script_doc WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL ORDER BY rowid DESC LIMIT 1'
        )
        .get(ctx.episodeId ?? '') as { structured: string } | undefined
      const fallbackRow =
        row ??
        (ctx.db
          .prepare('SELECT structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid DESC LIMIT 1')
          .get() as { structured: string } | undefined)
      if (fallbackRow?.structured) {
        scriptScenes = (ScriptStructuredSchema.parse(JSON.parse(fallbackRow.structured)).extraction?.scenes ?? []).map(
          (scene) => ({ name: scene.name.trim(), prompt: scene.prompt?.trim() })
        )
      }
    } catch {
      scriptScenes = []
    }
    const scriptSceneNames = scriptScenes.map((scene) => scene.name)

    const sceneRefForShot = (shot: RenderShotRow): PromptRefInfo | null => {
      if (sceneRefs.length === 0) return null
      if (sceneRefs.length === 1) return sceneRefs[0]!
      const idx = Number(shot.scene_index)
      if (Number.isInteger(idx) && idx >= 1 && idx <= scriptSceneNames.length) {
        const target = scriptSceneNames[idx - 1]!
        const hit = sceneRefs.find((ref) => sceneNameMatches(ref.name, target))
        if (hit) return hit
      }
      return sceneRefs[0]!
    }

    const totalShotSec = shots.reduce((acc, s) => acc + Math.max(0, Number(s.dur_sec) || 0), 0)
    const durationSec =
      totalShotSec > 0 ? Math.min(15, Number((totalShotSec + 0.5).toFixed(1))) : Number(seg['requested_sec'] ?? 0)

    return {
      refs,
      characters,
      sceneRefs,
      primarySceneRef,
      props,
      audioOrder,
      speakingCanons,
      hasOnCameraDialogue,
      canonicalName,
      ensureSpeaker,
      genderOfCharacter,
      scriptScenes,
      sceneRefForShot,
      durationSec
    }
  }

  function promptTextOf(features: Record<string, unknown>): string {
    const value = features['prompt']
    return typeof value === 'string' ? trimSentence(value) : ''
  }

  /** 段内第 1 镜是否全景/建立镜：是则场景图同时充当 Shot 1 构图锚点。 */
  function isEstablishingShot(shot: ShotRow | undefined): boolean {
    if (!shot) return false
    if (/全景|远景|大全/.test(String(shot.size ?? ''))) return true
    return /全景|空镜|环境|建立/.test(String(shot.visual ?? ''))
  }

  /**
   * MiniMax-H3 V2 英文骨架六段式拼装（严格落地 12 条避坑规则）：
   * - <d>[Chinese] 原文</d> 以外全部用英文骨架，杜绝中文描述被模型误读成胡话；
   * - 台词由确定性代码逐字填入，前后绝不挂语气/情绪词；
   * - 旁白(vo)/心声(inner)不进提示词，仅出静音画面，后期 TTS 配音。
   */
  function buildH3EnglishSixSegmentVars(
    ctx: RenderContext,
    seg: Record<string, unknown>,
    shots: RenderShotRow[],
    skeleton?: H3EnglishSkeletonResult | null
  ): Record<string, string> {
    const plan = resolveSixSegmentPlan(ctx, seg, shots)
    const {
      refs,
      characters,
      sceneRefs,
      props,
      audioOrder,
      speakingCanons,
      canonicalName,
      ensureSpeaker,
      genderOfCharacter,
      scriptScenes,
      durationSec
    } = plan

    const charSkelByName = new Map<string, (typeof skeleton extends null | undefined ? never : NonNullable<typeof skeleton>['characters'][number])>()
    const sceneSkelByName = new Map<string, NonNullable<typeof skeleton>['scenes'][number]>()
    const propSkelByName = new Map<string, NonNullable<typeof skeleton>['props'][number]>()
    const shotSkelByNo = new Map<number, NonNullable<typeof skeleton>['shots'][number]>()
    if (skeleton) {
      for (const c of skeleton.characters) {
        charSkelByName.set(c.name, c)
        charSkelByName.set(canonicalName(c.name), c)
      }
      for (const s of skeleton.scenes) sceneSkelByName.set(s.name, s)
      for (const p of skeleton.props) propSkelByName.set(p.name, p)
      for (const sh of skeleton.shots) shotSkelByNo.set(sh.no, sh)
    }

    const refLegend = refs.map((ref) => `@图片${ref.order} = ${refKindLabel(ref.kind)}「${ref.name}」`).join('\n')

    // 1. subject_definitions（规则 3 / 5 / 11 / 12）
    const subjectLines: string[] = []
    let subjectIndex = 0
    const declaredAudioNos = new Set<number>()
    for (const character of characters) {
      subjectIndex++
      const canon = canonicalName(character.name)
      const isSpeaking = speakingCanons.has(canon) || audioOrder.has(canon)
      const speakerTag = isSpeaking ? ` (S${ensureSpeaker(canon)})` : ''
      const gender = genderOfCharacter(canon, character.name)
      const personWord = gender === 'female' ? 'woman' : 'man'
      const possessive = gender === 'female' ? 'her' : 'his'
      const skel = charSkelByName.get(character.name) ?? charSkelByName.get(canon)
      const nameEn = skel?.englishName || canon || character.name
      const keepRaw = skel?.keepDesc ? normalizeToEnglishQuotes(skel.keepDesc).replace(/[.。]+$/g, '').trim() : ''
      const keepCased = keepRaw ? keepRaw.charAt(0).toUpperCase() + keepRaw.slice(1) : ''
      const keepClause = keepCased && keepCased.includes(`<Picture ${character.order}>`)
        ? `${keepCased}.`
        : `Keep ${possessive} face, hair and wardrobe from <Picture ${character.order}>.`
      const voicePart = isSpeaking
        ? ` Voice: ${sanitizeEnglishVoiceDesc(skel?.voiceDesc, gender)}.`
        : ''
      subjectLines.push(
        `<Subject ${subjectIndex}> ${nameEn}${speakerTag}, the ${personWord} from <Picture ${character.order}>. ${keepClause}${voicePart}`
      )
      const audioNo = audioOrder.get(canon)
      if (audioNo) {
        declaredAudioNos.add(audioNo)
        const speaker = ensureSpeaker(canon)
        subjectLines.push(
          `<Audio ${audioNo}> Timbre reference for (S${speaker}) only. Do not copy any words or sentences from this audio.`
        )
      }
    }
    for (const [speakerKey, audioNo] of audioOrder.entries()) {
      if (declaredAudioNos.has(audioNo)) continue
      declaredAudioNos.add(audioNo)
      const speaker = ensureSpeaker(speakerKey)
      subjectLines.push(
        `<Audio ${audioNo}> Timbre reference for (S${speaker}) only. Do not copy any words or sentences from this audio.`
      )
    }

    if (sceneRefs.length > 0) {
      for (const sceneRef of sceneRefs) {
        subjectIndex++
        const skel = sceneSkelByName.get(sceneRef.name)
        const nameEn = skel?.englishName || sceneRef.name
        const descEn = skel?.desc
          ? normalizeToEnglishQuotes(skel.desc).replace(/[.。]+$/g, '')
          : `keep the location layout and natural lighting from <Picture ${sceneRef.order}>`
        subjectLines.push(`<Subject ${subjectIndex}> ${nameEn} from <Picture ${sceneRef.order}>: ${descEn}.`)
      }
    } else {
      const segSceneName = String(seg['scene'] ?? '').trim()
      if (segSceneName && segSceneName !== '待确认场景') {
        const skel = sceneSkelByName.get(segSceneName)
        let layoutFallback = ''
        try {
          const assetRow = ctx.db
            .prepare("SELECT features FROM asset WHERE kind = 'scene' AND name = ? ORDER BY rowid LIMIT 1")
            .get(segSceneName) as { features: string } | undefined
          if (assetRow) layoutFallback = promptTextOf(parseFeatures(assetRow.features))
        } catch {
          /* 兼容极简测试库 */
        }
        if (!layoutFallback) {
          const matched = scriptScenes.find((s) => sceneNameMatches(s.name, segSceneName))
          if (matched?.prompt) layoutFallback = trimSentence(matched.prompt)
        }
        subjectIndex++
        const nameEn = skel?.englishName || segSceneName
        const descEn = skel?.desc
          ? normalizeToEnglishQuotes(skel.desc).replace(/[.。]+$/g, '')
          : layoutFallback || 'realistic on-location interior'
        subjectLines.push(`<Subject ${subjectIndex}> ${nameEn}: ${descEn}.`)
      }
    }

    for (const prop of props) {
      subjectIndex++
      const skel = propSkelByName.get(prop.name)
      const nameEn = skel?.englishName || prop.name
      const descRaw = skel?.desc
        ? normalizeToEnglishQuotes(skel.desc).replace(/[.。]+$/g, '')
        : `keep the appearance from <Picture ${prop.order}>`
      const propNoun = nameEn.replace(/^the\s+/i, '').toLowerCase()
      const descEn = /\bsame\b/i.test(descRaw) ? descRaw : `${descRaw}. It is the same ${propNoun} in every shot`
      subjectLines.push(`<Subject ${subjectIndex}> ${nameEn} from <Picture ${prop.order}>: ${descEn}.`)
    }
    const subjectDefinitions = subjectLines.join('\n')

    // 2. detailed_description（V3 规则 1 / 2 / 5 / 7 / 8 / 9 / 10 / 11 / 12 / 13）
    let cursor = 0
    const resolvedCamerasEn: string[] = []
    const shotBodyLines: string[] = []
    const dialogueManifest: { shotNo: number; speaker: number }[] = []

    for (const [index, shot] of shots.entries()) {
      const duration = Number(shot.dur_sec) || 0
      const start = cursor
      const end = cursor + duration
      cursor = end
      const skel = shotSkelByNo.get(shot.no)
      const sizeEn = skel?.sizeEn || shotSizeToEnglish(shot.size)
      const framingPart = skel?.framingEn ? `, ${skel.framingEn.replace(/[.。]+$/g, '')}` : ''
      const actionRaw = skel?.actionEn || sanitizeH3VisualText(shot.visual) || trimSentence(shot.visual)
      const actionEn = normalizeToEnglishQuotes(actionRaw).replace(/[.。]+$/g, '')
      const cameraEn = skel?.cameraEn ? skel.cameraEn.replace(/[.。]+$/g, '') : cameraToEnglish(shot.camera)
      resolvedCamerasEn.push(cameraEn)

      const prefix =
        index === 0
          ? `[Shot ${index + 1}] ${fmtSec(start)}-${fmtSec(end)}s`
          : `At ${fmtTimecode(start)} hard cut to [Shot ${index + 1}] ${fmtSec(start)}-${fmtSec(end)}s`

      let line = `${prefix} ${sizeEn}${framingPart}. ${actionEn}. ${cameraEn}.`
      const resolvedKind = shot.line?.trim()
        ? resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, ctx.narratorAliases)
        : 'action'

      if (shot.line?.trim() && resolvedKind === 'dialogue') {
        const speakerName = canonicalName(shot.speaker) || 'Character'
        const speaker = ensureSpeaker(speakerName)
        const gender = genderOfCharacter(speakerName, shot.speaker ?? '')
        const pronoun = gender === 'female' ? 'she' : 'he'
        const possessive = gender === 'female' ? 'her' : 'his'
        // 规则 7：句首微留 0.2-0.4s，句尾留 0.5-1s 缓冲
        const spokenChars = shot.line.replace(/[，。！？、；：""''（）\s.,!?]/g, '').length
        const estSpeechSec = spokenChars / 4.8
        const slack = Math.max(0, duration - estSpeechSec)
        const leadOffset = slack >= 0.8 ? 0.4 : slack >= 0.4 ? 0.3 : 0.2
        const dialogueStart = Math.min(
          Number((start + leadOffset).toFixed(3)),
          Math.max(start, Number((end - 0.5).toFixed(3)))
        )
        dialogueManifest.push({ shotNo: index + 1, speaker })
        // 规则 2：<d> 前只留 says:，<d> 后只留 Then she/he closes her/his mouth.，绝不挂语气/情绪词
        line += ` At ${fmtTimecode(dialogueStart)} (S${speaker}) says: <d>[Chinese] ${shot.line.trim()}</d> Then ${pronoun} closes ${possessive} mouth.`
      } else if (!/\blips\s+closed\b/i.test(actionEn)) {
        // 规则 5：静音/旁白/心声镜头只写 No one speaks.（或 action 中已写 lips closed）
        line += ' No one speaks.'
      }
      shotBodyLines.push(line)
    }
    const shotList = [buildCameraHeaderLine(resolvedCamerasEn), ...shotBodyLines].join('\n')

    // 3. summary（规则 4 & 7：方括号前缀 + 参考关系 + 空间锚点 + 正面列举人声并锚定在镜头开头说，绝不写梗概和音频否定句）
    const taskPrefix = audioOrder.size > 0 ? '[reference generation + audio reference]' : '[reference generation]'
    const refClauses: string[] = []
    if (sceneRefs.length === 1) {
      refClauses.push(`<Picture ${sceneRefs[0]!.order}> is the location`)
    } else if (sceneRefs.length > 1) {
      refClauses.push(`${formatEnglishList(sceneRefs.map((s) => `<Picture ${s.order}>`))} are the locations`)
    }
    if (characters.length === 1) {
      refClauses.push(`<Picture ${characters[0]!.order}> is the character`)
    } else if (characters.length > 1) {
      refClauses.push(
        `${formatEnglishList(characters.map((c) => `<Picture ${c.order}>`))} are the ${countWordEn(characters.length)} characters`
      )
    }
    if (props.length === 1) {
      refClauses.push(`<Picture ${props[0]!.order}> is the prop`)
    } else if (props.length > 1) {
      refClauses.push(`${formatEnglishList(props.map((p) => `<Picture ${p.order}>`))} are the props`)
    }
    for (const [owner, audioNo] of audioOrder.entries()) {
      refClauses.push(`<Audio ${audioNo}> provides the timbre of (S${ensureSpeaker(owner)})`)
    }

    const summaryParts: string[] = [
      `${taskPrefix} A ${fmtSec(durationSec)}-second, ${shots.length}-shot live-action clip.`
    ]
    if (refClauses.length > 0) summaryParts.push(`${refClauses.join(', ')}.`)
    if (skeleton?.spatialAnchor) {
      summaryParts.push(`${skeleton.spatialAnchor.replace(/[.。]+$/g, '')}.`)
    }
    if (dialogueManifest.length === 1) {
      const only = dialogueManifest[0]!
      summaryParts.push(
        `The only voice in the clip is one line of dialogue: (S${only.speaker}) speaking at the start of [Shot ${only.shotNo}].`
      )
    } else if (dialogueManifest.length > 1) {
      const items = dialogueManifest.map((d) => `(S${d.speaker}) speaking at the start of [Shot ${d.shotNo}]`)
      summaryParts.push(
        `The only voices in the clip are ${countWordEn(dialogueManifest.length)} lines of dialogue: ${formatEnglishList(items)}.`
      )
    } else {
      summaryParts.push('Ambient sound only.')
    }
    const summary = summaryParts.join(' ')

    // 4. retention_analysis（规则 11：音频仅 reference，绝不复制内容）
    const retentionParts: string[] = []
    for (const ref of refs) {
      if (ref.kind === 'scene') retentionParts.push(`<Picture ${ref.order}> layout fully_preserved.`)
      else if (ref.kind === 'character') retentionParts.push(`<Picture ${ref.order}> face, hair and wardrobe fully_preserved.`)
      else retentionParts.push(`<Picture ${ref.order}> appearance fully_preserved.`)
    }
    for (const audioNo of audioOrder.values()) {
      retentionParts.push(`<Audio ${audioNo}> timbre reference only, no content copied.`)
    }
    const retentionAnalysis = retentionParts.length > 0 ? retentionParts.join(' ') : 'All visual elements fully_preserved.'

    // 5. overall_soundscape & non_diegetic_music（规则 8）
    const soundscape = sanitizeEnglishSoundscape(skeleton?.soundscapeEn)

    return {
      refLegend,
      subjectDefinitions,
      summary,
      retentionAnalysis,
      shotList,
      soundscape,
      music: 'N/A'
    }
  }

  /** 生成 MiniMax-H3 六段式提示词的六个槽位变量（常规短剧走 V2 英文骨架，信息流推销保留中文口播版）。 */
  function buildSixSegmentVars(
    ctx: RenderContext,
    seg: Record<string, unknown>,
    shots: RenderShotRow[],
    englishSkeleton?: H3EnglishSkeletonResult | null
  ): Record<string, string> {
    const infoflow = isInfoflowStyle(ctx.styleId)
    if (!infoflow) {
      return buildH3EnglishSixSegmentVars(ctx, seg, shots, englishSkeleton)
    }
    const plan = resolveSixSegmentPlan(ctx, seg, shots)
    const {
      refs,
      characters,
      sceneRefs,
      primarySceneRef,
      props,
      audioOrder,
      speakingCanons,
      hasOnCameraDialogue,
      canonicalName,
      ensureSpeaker,
      genderOfCharacter,
      scriptScenes,
      sceneRefForShot,
      durationSec
    } = plan

    const refLegend = refs.map((ref) => `@图片${ref.order} = ${refKindLabel(ref.kind)}「${ref.name}」`).join('\n')

    const subjectLines: string[] = []
    let subjectIndex = 0
    const declaredAudioNos = new Set<number>()
    for (const character of characters) {
      subjectIndex++
      const canon = canonicalName(character.name)
      const isSpeaking = speakingCanons.has(canon) || audioOrder.has(canon)
      const speakerTag = isSpeaking ? `（S${ensureSpeaker(canon)}）` : ''
      const displayName = canon && canon !== character.name ? `${character.name}（${canon}）` : character.name
      const appearance =
        characterAppearanceOf(ctx, canon) ||
        characterAppearanceOf(ctx, character.name) ||
        promptTextOf(character.features) ||
        '外形以参考图为准'
      subjectLines.push(
        `<Subject ${subjectIndex}> ${displayName}${speakerTag}，${appearance}。脸、发型、服装全部来自 <Picture ${character.order}>。`
      )
      const audioNo = audioOrder.get(canon)
      if (audioNo) {
        declaredAudioNos.add(audioNo)
        const speaker = ensureSpeaker(canon)
        subjectLines.push(`<Audio ${audioNo}> (S${speaker}) 的音色参考，声线完全复制该音频。`)
      }
    }
    // 兜底：若存在已分配的参考音频（如开口说话角色无参考图），仍在 subject_definitions 中声明，避免正文悬空引用 <Audio N>
    for (const [speakerKey, audioNo] of audioOrder.entries()) {
      if (declaredAudioNos.has(audioNo)) continue
      declaredAudioNos.add(audioNo)
      const speaker = ensureSpeaker(speakerKey)
      subjectLines.push(`<Audio ${audioNo}> (S${speaker}) 的音色参考，声线完全复制该音频。`)
    }
    if (sceneRefs.length > 0) {
      for (const sceneRef of sceneRefs) {
        subjectIndex++
        const layout = promptTextOf(sceneRef.features) || '场景布局与陈设以参考图为准'
        subjectLines.push(`<Subject ${subjectIndex}> ${sceneRef.name}：${layout}。来自 <Picture ${sceneRef.order}>。`)
        if (sceneRef === primarySceneRef && isEstablishingShot(shots[0])) {
          subjectLines.push(`<Picture ${sceneRef.order}> 同时作为 [Shot 1] 的构图锚点，首帧复刻该构图。`)
        }
      }
    } else {
      // 场景尚未上传/绑定参考图时的文字兜底：从资产表或剧本抽取里取该场景的环境描述，避免提示词彻底丢失场景上下文
      const segSceneName = String(seg['scene'] ?? '').trim()
      if (segSceneName && segSceneName !== '待确认场景') {
        let layout = ''
        try {
          const assetRow = ctx.db
            .prepare("SELECT features FROM asset WHERE kind = 'scene' AND name = ? ORDER BY rowid LIMIT 1")
            .get(segSceneName) as { features: string } | undefined
          if (assetRow) layout = promptTextOf(parseFeatures(assetRow.features))
        } catch {
          /* 兼容极简测试库 */
        }
        if (!layout) {
          const matched = scriptScenes.find((s) => sceneNameMatches(s.name, segSceneName))
          if (matched?.prompt) layout = trimSentence(matched.prompt)
        }
        subjectIndex++
        subjectLines.push(
          `<Subject ${subjectIndex}> ${segSceneName}（场景环境）：${layout || `${segSceneName}真实写实环境`}。`
        )
      }
    }
    for (const prop of props) {
      subjectIndex++
      const usage = promptTextOf(prop.features) || '按参考图使用'
      subjectLines.push(`<Subject ${subjectIndex}> ${prop.name}，来自 <Picture ${prop.order}>；${usage}。`)
    }
    const subjectDefinitions = subjectLines.join('\n')

    // summary：自然流畅的视觉概述，绝不写「3镜2切」「一段/二段/三段」等元信息术语（实测会被模型直接烧成画面文字）。
    const clauses = shots.map((shot) => compactVisualClause(shot.visual, 46)).filter((item) => item)
    const flowDesc =
      clauses.length === 0
        ? ''
        : clauses.length === 1
          ? `${clauses[0]}。`
          : `起手${clauses[0]}；随后硬切，${clauses.slice(1).join('；紧接着硬切，')}。`
    const summary = infoflow
      ? `全片约${fmtSec(durationSec)}秒，摄影机现场直拍高能量信息流口播原始实拍素材，未经任何后期剪辑包装，每镜开头动作立即启动、不留静帧空镜，全部镜头间干脆硬切，露脸镜头主播直视镜头、表情饱满热情，纯手部产品特写画面干净锐利。${flowDesc}`
      : `全片约${fmtSec(durationSec)}秒，摄影机现场直拍原始实拍素材，未经任何后期剪辑包装，每镜开头动作立即启动、不留静帧空镜，全部镜头间干脆硬切。${flowDesc}`

    // retention_analysis：视觉/音色全部 fully_preserved，并附正向干净画面说明（不堆字幕触发词）。
    const retentionParts: string[] = []
    for (const ref of refs) {
      if (ref.kind === 'character') retentionParts.push(`<Picture ${ref.order}> 的脸与服装 fully_preserved；`)
      else if (ref.kind === 'scene')
        retentionParts.push(`<Picture ${ref.order}> 的物件布局 fully_preserved；场景布局 fully_preserved；`)
      else retentionParts.push(`<Picture ${ref.order}> 的外观 fully_preserved；`)
    }
    const retainedAudioNos = new Set<number>()
    for (const character of characters) {
      const audioNo = audioOrder.get(canonicalName(character.name))
      if (audioNo) {
        retainedAudioNos.add(audioNo)
        retentionParts.push(`<Audio ${audioNo}> 音色 fully_preserved；`)
      }
    }
    for (const audioNo of audioOrder.values()) {
      if (retainedAudioNos.has(audioNo)) continue
      retainedAudioNos.add(audioNo)
      retentionParts.push(`<Audio ${audioNo}> 音色 fully_preserved；`)
    }
    for (const character of characters) {
      const canon = canonicalName(character.name)
      if (audioOrder.has(canon) || !speakingCanons.has(canon)) continue
      const speaker = ensureSpeaker(canon)
      const gender = genderOfCharacter(canon, character.name) === 'female' ? '女' : '男'
      retentionParts.push(`(S${speaker}) 无参考音频，用自然成年${gender}声，片内保持一致；`)
    }
    if (infoflow) {
      retentionParts.push('纯实拍原生干净画面，对白仅通过人声音轨说出，露脸镜头口型与热情推销神态高度同步。')
    } else if (!hasOnCameraDialogue) {
      retentionParts.push('纯实拍原生干净画面，纯环境声无对白，画面保持整洁不叠加任何浮字。')
    } else {
      retentionParts.push('纯实拍原生干净画面，对白仅通过人声音轨说出，画面保持整洁不叠加任何浮字。')
    }
    const retentionAnalysis = retentionParts.join('')

    // shotList：每镜一行；第 2 镜起加明确硬切时间码；多场景段显式标注每镜对应 <Picture N> 背景。
    // 终极版音画解耦：只有开口对白（dialogue）才写入 <d>[Chinese] ... </d>；
    // 旁白（vo）与心声（inner）只保留干净画面与环境音效，由后期自行 TTS 配音，从根源杜绝抢口型与乱码人声。
    let cursor = 0
    let prevSceneOrder: number | null = null
    const seenSceneOrders = new Set<number>()
    const shotLines: string[] = []
    for (const [index, shot] of shots.entries()) {
      const duration = Number(shot.dur_sec) || 0
      const start = cursor
      const end = cursor + duration
      cursor = end
      const size = shot.size ?? '中景'
      const shotScene = sceneRefForShot(shot)
      let scenePrefix = ''
      if (index === 0 && shotScene && isEstablishingShot(shot)) {
        scenePrefix = `复刻 <Picture ${shotScene.order}>（${shotScene.name}）构图，`
      } else if (sceneRefs.length > 1 && shotScene) {
        if (index === 0) {
          scenePrefix = `背景为 <Picture ${shotScene.order}>（${shotScene.name}），`
        } else if (shotScene.order !== prevSceneOrder) {
          const verb = seenSceneOrders.has(shotScene.order) ? '切回' : '切至'
          scenePrefix = `场景${verb} <Picture ${shotScene.order}>（${shotScene.name}），`
        }
      }
      if (shotScene) {
        prevSceneOrder = shotScene.order
        seenSceneOrders.add(shotScene.order)
      }

      const prefix = index === 0 ? `[Shot ${index + 1}] ` : `At ${fmtTimecode(start)} 硬切至 [Shot ${index + 1}] `
      const cleanVisual = sanitizeH3VisualText(shot.visual) || trimSentence(shot.visual)
      let line = `${prefix}${fmtSec(start)}–${fmtSec(end)}s ${size}：${scenePrefix}${cleanVisual}。镜头 ${cameraThreePiece(shot.camera)}。`
      const resolvedKind = shot.line?.trim()
        ? resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, ctx.narratorAliases)
        : 'action'
      if (shot.line?.trim() && resolvedKind === 'dialogue') {
        const speakerName = canonicalName(shot.speaker) || '角色'
        const speaker = ensureSpeaker(speakerName)
        const audioNo = audioOrder.get(speakerName)
        const audioPart = audioNo ? `以 <Audio ${audioNo}> 的音色、` : ''
        const delivery = spokenDeliveryOf({
          lineKind: resolvedKind,
          line: shot.line,
          visual: shot.visual,
          styleId: ctx.styleId,
          explicitTone: shot.tone
        })
        line += ` 约${fmtSec(start)}s (S${speaker}) ${audioPart}${delivery} <d>[Chinese] ${shot.line}</d>`
      } else if (!infoflow) {
        const shotSound = sanitizeSoundCue(shot.sound)
        if (shotSound) line += ` 仅${shotSound}。`
      }
      shotLines.push(line)
    }
    const shotList = shotLines.join('\n')

    const sounds = [...new Set(shots.map((shot) => sanitizeSoundCue(shot.sound)).filter((item) => item))]
    const soundscape = infoflow
      ? `高清无线领夹麦直录人声，${sounds.length ? sounds.join('、') : '极轻微现场自然环境底噪'}。`
      : hasOnCameraDialogue
        ? `高清现场同期人声，${sounds.length ? sounds.join('、') : '极轻微现场自然环境底噪'}。`
        : sounds.length
          ? `${sounds.join('、')}。`
          : '室内安静，轻微自然环境声。'

    return {
      refLegend,
      subjectDefinitions,
      summary,
      retentionAnalysis,
      shotList,
      soundscape,
      music: '无。'
    }
  }

  /** 把一段的镜头列表渲染成提示词、落盘并写一条 prompt_rev。 */
  function writeSegmentRender(
    ctx: RenderContext,
    seg: Record<string, unknown>,
    shots: RenderShotRow[],
    englishSkeleton?: H3EnglishSkeletonResult | null
  ): { file: string; no: number; text: string } {
    const isSixSegment = ctx.body.includes('{{subjectDefinitions}}')
    const rendered = renderPrompt(ctx.body, {
      aspect: ctx.aspect,
      refImages: '（生成时按实际参考图清单填入）',
      durationSec: String(seg['requested_sec']),
      contentSec: Number(seg['content_sec']).toFixed(2),
      leadInSec: String(seg['lead_in_sec'] ?? 0.25),
      tailOutSec: String(seg['tail_out_sec'] ?? 0.25),
      shotList: shotListText(shots, ctx.narratorAliases),
      dialogueLines: dialogueText(shots, ctx.narratorAliases),
      styleNotes: '',
      ...(isSixSegment ? buildSixSegmentVars(ctx, seg, shots, englishSkeleton) : {})
    })
    if (rendered.missing.length) {
      throw appError('validate', 'VALIDATION', `模板缺少变量：${rendered.missing.join(', ')}`)
    }

    // 新版六段式才做黑名单过滤，避免影响其他模板既有输出。
    const finalText = isSixSegment ? applyBlacklist(rendered.text) : rendered.text
    const text = `${finalText.trimEnd()}\n`
    const segNo = Number(seg['no'])
    const file = promptFile(ctx.projectPath, ctx.fileTag, segNo)
    writeFileSync(file, text, 'utf-8')
    insertRev(ctx.db, String(seg['id']), text, ctx.styleId, ctx.styleVersion, 'template')
    return { file, no: segNo, text }
  }

  /**
   * MiniMax H3 V2 英文骨架转换：一次 JSON LLM 调用把本段角色/场景/道具/空间锚点/分镜动作/物理音效
   * 全部转成符合 12 条避坑规则的纯英文结构，台词原文绝不交由 LLM 改写。
   */
  async function translateSegmentToH3English(
    ctx: RenderContext,
    seg: Record<string, unknown>,
    level: PromptLevel,
    genre: SegmentGenre,
    shots: RenderShotRow[],
    llmFactory?: () => LlmLike,
    lessons: string[] = []
  ): Promise<{ skeleton: H3EnglishSkeletonResult | null; warning: string | null }> {
    if (shots.length === 0) return { skeleton: null, warning: null }
    if (!llmFactory) return { skeleton: null, warning: '未接入 LLM，无法把中文分镜翻成英文骨架，已用基础英文骨架回退' }
    let llm: LlmLike
    try {
      llm = llmFactory()
    } catch (e) {
      return {
        skeleton: null,
        warning: `英文骨架 LLM 不可用（${e instanceof Error ? e.message : String(e)}），已用基础英文骨架回退`
      }
    }
    try {
      const plan = resolveSixSegmentPlan(ctx, seg, shots)
      const { characters, sceneRefs, props, speakingCanons, audioOrder, canonicalName, ensureSpeaker, genderOfCharacter, scriptScenes, durationSec } = plan
      const refCharNames = [...new Set(characters.map((c) => canonicalName(c.name)).filter(Boolean))]

      const charInputs = characters.map((c) => {
        const canon = canonicalName(c.name)
        const isSpeaking = speakingCanons.has(canon) || audioOrder.has(canon)
        return {
          name: c.name,
          pictureNo: c.order,
          speakerTag: isSpeaking ? `S${ensureSpeaker(canon)}` : null,
          gender: genderOfCharacter(canon, c.name),
          appearance: characterAppearanceOf(ctx, canon) || characterAppearanceOf(ctx, c.name) || promptTextOf(c.features),
          voicePrompt: isSpeaking ? characterVoicePromptOf(ctx, canon) || characterVoicePromptOf(ctx, c.name) : ''
        }
      })

      const sceneInputs =
        sceneRefs.length > 0
          ? sceneRefs.map((s) => ({
              name: s.name,
              pictureNo: s.order,
              layout: promptTextOf(s.features)
            }))
          : (() => {
              const segSceneName = String(seg['scene'] ?? '').trim()
              if (!segSceneName || segSceneName === '待确认场景') return []
              const matched = scriptScenes.find((s) => sceneNameMatches(s.name, segSceneName))
              return [{ name: segSceneName, pictureNo: null, layout: matched?.prompt ?? '' }]
            })()

      const propInputs = props.map((p) => ({
        name: p.name,
        pictureNo: p.order,
        usage: promptTextOf(p.features)
      }))

      let cursor = 0
      const shotInputs = shots.map((shot) => {
        const dur = Number(shot.dur_sec) || 0
        const startSec = Number(cursor.toFixed(2))
        cursor += dur
        const endSec = Number(cursor.toFixed(2))
        const resolvedKind = shot.line?.trim()
          ? resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, ctx.narratorAliases)
          : 'action'
        const hasDialogue = Boolean(shot.line?.trim()) && resolvedKind === 'dialogue'
        const speakerCanon = canonicalName(shot.speaker)
        const silentCoStars = !hasDialogue
          ? refCharNames.filter((name) => name !== speakerCanon)
          : []
        return {
          no: shot.no,
          startSec,
          endSec,
          durSec: dur,
          size: shot.size ?? '中景',
          camera: shot.camera ?? '固定',
          visual: shot.visual,
          sound: sanitizeSoundCue(shot.sound),
          hasDialogue,
          speaker: hasDialogue ? speakerCanon || String(shot.speaker ?? '') : '',
          lineKind: resolvedKind,
          dialogueLine: hasDialogue ? String(shot.line ?? '').trim() : '',
          ...(silentCoStars.length ? { silentCoStars } : {})
        }
      })

      const request = buildH3EnglishSkeletonRequest({
        level,
        genre,
        aspect: ctx.aspect,
        durationSec,
        characters: charInputs,
        scenes: sceneInputs,
        props: propInputs,
        shots: shotInputs
      })
      const result = await llm.completeJson(
        { ...request, system: appendLessons(request.system ?? '', lessons) },
        parseH3EnglishSkeleton
      )
      if (!result.ok) {
        return { skeleton: null, warning: `英文骨架转换失败（${result.error.message}），已用基础英文骨架回退` }
      }
      const missing = shots.filter((s) => !result.data.shots.some((item) => item.no === s.no)).length
      return {
        skeleton: result.data,
        warning: missing > 0 ? `英文骨架仅转换了 ${shots.length - missing}/${shots.length} 镜，其余保留原文` : null
      }
    } catch (e) {
      return {
        skeleton: null,
        warning: `英文骨架转换失败（${e instanceof Error ? e.message : String(e)}），已用基础英文骨架回退`
      }
    }
  }

  /**
   * 按档位重写该段所有 shot.visual 与说话语气 tone：一次 LLM 调用；不动 shot 表。
   * simple 原样返回（保留快速渲染）；LLM 不可用/失败/缺镜时回退原文并给出 warning。
   */
  async function rewriteShotsForLevel(
    ctx: RenderContext,
    seg: Record<string, unknown>,
    level: PromptLevel,
    genre: SegmentGenre,
    styleId: string,
    shots: RenderShotRow[],
    llmFactory?: () => LlmLike,
    lessons: string[] = []
  ): Promise<{ shots: RenderShotRow[]; warning: string | null }> {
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
      // 解析本段参考角色名单，用于给画外内心独白/旁白镜头自动点名「同框无台词配角（silentCoStars）」
      const aliasMap = buildCharacterAliasMap(ctx.db)
      const canonical = (raw: string | null | undefined): string => {
        const key = String(raw ?? '').trim()
        return key ? (aliasMap.get(key) ?? key) : ''
      }
      let refChars: string[] = []
      if (deps.referencesFor) {
        try {
          refChars = deps
            .referencesFor({ projectPath: ctx.projectPath, segmentNo: Number(seg['no']), episodeId: ctx.episodeId })
            .filter((r) => normalizeRefKind(r.kind) === 'character')
            .map((r) => canonical(r.name))
            .filter(Boolean)
        } catch {
          refChars = []
        }
      }
      const uniqueRefChars = [...new Set(refChars)]

      const request = buildVisualRewriteRequest({
        level,
        genre,
        styleId,
        shots: shots.map((shot) => {
          const resolvedKind = shot.line
            ? resolveLineKind({ speaker: shot.speaker, text: shot.line, kind: shot.line_kind }, ctx.narratorAliases)
            : shot.line_kind
          const speakerCanon = canonical(shot.speaker)
          const silentCoStars =
            resolvedKind === 'inner' || resolvedKind === 'vo'
              ? uniqueRefChars.filter((name) => name !== speakerCanon)
              : []
          return {
            no: shot.no,
            size: shot.size,
            camera: shot.camera,
            visual: shot.visual,
            line: shot.line,
            speaker: shot.speaker,
            lineKind: resolvedKind,
            ...(silentCoStars.length ? { silentCoStars } : {})
          }
        })
      })
      const result = await llm.completeJson(
        { ...request, system: appendLessons(request.system ?? '', lessons) },
        parseVisualRewrite
      )
      if (!result.ok) {
        return { shots, warning: `档位「${label}」动作重写失败（${result.error.message}），已保留原文` }
      }
      const byNo = new Map(result.data.map((item) => [item.no, item]))
      let missing = 0
      const next = shots.map((shot) => {
        const item = byNo.get(shot.no)
        if (!item) {
          missing++
          return shot
        }
        return {
          ...shot,
          visual: item.visual,
          ...(item.establishVisual ? { establishVisual: item.establishVisual } : {}),
          ...(item.tone ? { tone: item.tone } : {})
        }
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
      writeTtsScriptFile(db, projectPath, episodeId)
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
      insertRev(db, ctx.id, text, latest.style_id, latest.style_version, 'ai')
      writeFileSync(promptFile(projectPath, ctx.fileTag, no), text, 'utf-8')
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
        return { no: null, level, projectLevel: level }
      }
      const ctx = segmentContext(db, no, episodeId)
      db.prepare('UPDATE segment SET prompt_level = ? WHERE id = ?').run(level, ctx.id)
      return { no, level, projectLevel: ctx.projectLevel }
    },

    setGenre({ projectPath, episodeId, no, genre }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ctx = segmentContext(db, no, episodeId)
      db.prepare('UPDATE segment SET genre = ? WHERE id = ?').run(genre, ctx.id)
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
        system: appendLessons(rerunEditSystem(ctx, latest.style_id), readLessons(db)),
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
      return feedbackViewById(db, feedbackId)
    },

    listFeedback({ projectPath, episodeId, limit }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!project) return []
      const maxRows = Math.max(1, Math.min(500, limit ?? 50))
      if (episodeId) {
        const episode = resolveEpisode(db, episodeId)
        if (!episode) return []
        const clause = isDefaultEpisode(db, episode)
          ? '(episode_id = ? OR episode_id IS NULL)'
          : 'episode_id = ?'
        const rows = db
          .prepare(
            `SELECT * FROM rerun_feedback
             WHERE project_id = ?
               AND segment_no IN (SELECT no FROM segment WHERE ${clause})
             ORDER BY created_at DESC LIMIT ?`
          )
          .all(project.id, episode.id, maxRows) as Record<string, unknown>[]
        return rows.map((row) => feedbackView(row))
      }
      const rows = db
        .prepare('SELECT * FROM rerun_feedback WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(project.id, maxRows) as Record<string, unknown>[]
      return rows.map((row) => feedbackView(row))
    },

    render(input) {
      const ctx = renderContextOf(input)
      const enabled = boardEnabledShotIds(ctx.db, ctx.projectId)
      const files: string[] = []
      const segments: { no: number; text: string }[] = []
      for (const seg of ctx.segs) {
        const shots = remainingShots(shotRowsOf(ctx.db, String(seg['id'])), enabled)
        const written = writeSegmentRender(ctx, seg, shots)
        files.push(written.file)
        segments.push({ no: written.no, text: written.text })
      }
      writeTtsScriptFile(ctx.db, input.projectPath, input.episodeId)
      return { files, segments, warnings: [] }
    },

    async renderWithLlm(input, llmFactory) {
      const ctx = renderContextOf(input)
      const lessons = readLessons(ctx.db)
      const enabled = boardEnabledShotIds(ctx.db, ctx.projectId)
      const files: string[] = []
      const segments: { no: number; text: string }[] = []
      const warnings: string[] = []
      for (const seg of ctx.segs) {
        let shots = remainingShots(shotRowsOf(ctx.db, String(seg['id'])), enabled)
        const segNo = Number(seg['no'])
        const level = promptLevelOrDefault(seg['prompt_level'] ?? ctx.projectLevel)
        const genre = genreOrDefault(seg['genre'])
        const useH3English = ctx.body.includes('{{subjectDefinitions}}') && !isInfoflowStyle(ctx.styleId)
        if (useH3English) {
          const translated = await translateSegmentToH3English(ctx, seg, level, genre, shots, llmFactory, lessons)
          if (translated.warning) warnings.push(`第 ${segNo} 段：${translated.warning}`)
          const written = writeSegmentRender(ctx, seg, shots, translated.skeleton)
          files.push(written.file)
          segments.push({ no: written.no, text: written.text })
        } else {
          const rewritten = await rewriteShotsForLevel(ctx, seg, level, genre, ctx.styleId, shots, llmFactory, lessons)
          if (rewritten.warning) warnings.push(`第 ${segNo} 段：${rewritten.warning}`)
          shots = rewritten.shots
          const written = writeSegmentRender(ctx, seg, shots)
          files.push(written.file)
          segments.push({ no: written.no, text: written.text })
        }
      }
      writeTtsScriptFile(ctx.db, input.projectPath, input.episodeId)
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
      return { no, rev: Number(latestRow.rev), text: latestRow.text, revs: remaining }
    }
  }
}
