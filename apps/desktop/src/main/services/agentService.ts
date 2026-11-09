import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appError } from '@dc/contracts'
import type { Episode } from '@dc/contracts'
import { isDefaultEpisode, resolveEpisode } from './episodeService'
import type { LlmLike, ScriptService } from './scriptService'
import type { StoryboardService } from './storyboardService'
import type { PromptService } from './promptService'

export interface AgentTurn {
  role: 'user' | 'assistant'
  content: string
  at: string
}

export interface AgentProposal {
  tool: string
  args: Record<string, unknown>
  reason: string
}

export interface AgentPlanStep {
  tool: string
  args: Record<string, unknown>
  reason: string
}

export type AgentPlanStepState = 'done' | 'failed' | 'skipped'

export interface AgentPlanStepResult {
  /** 步骤序号，从 1 开始 */
  index: number
  /** 计划总步数 */
  total: number
  tool: string
  reason: string
  ok: boolean
  state: AgentPlanStepState
  summary: string
}

export interface AgentPlanOutcome {
  runId: string
  results: AgentPlanStepResult[]
  /** 用户主动停止（剩余步骤未执行） */
  stopped: boolean
  /** 所有步骤都执行成功 */
  completed: boolean
  summary: string
}

export interface AgentService {
  chat(input: {
    projectPath: string
    message: string
    llm: LlmLike
    /** 当前集；不传 = 默认集（第 1 集），旧调用行为不变 */
    episodeId?: string
  }): Promise<{ reply: string; proposal: AgentProposal | null; plan: AgentPlanStep[] | null }>
  paidAuth(input: { projectPath: string }): PaidAuth
  grantPaid(input: { projectPath: string; mode: Exclude<PaidAuthMode, 'none'>; times?: number }): PaidAuth
  execute(input: {
    projectPath: string
    tool: string
    args: Record<string, unknown>
    /** 当前集；不传 = 默认集（第 1 集），旧调用行为不变 */
    episodeId?: string
  }): Promise<{ summary: string }>
  runPlan(input: {
    projectPath: string
    steps: AgentPlanStep[]
    runId?: string
    /** 当前集；计划里每一步都落在这一集 */
    episodeId?: string
  }): Promise<AgentPlanOutcome>
  /** 请求停止正在执行的计划；执行前会检查该标志，停止后不再执行剩余步骤 */
  cancelPlan(input: { projectPath: string; runId?: string }): { cancelled: boolean }
  history(input: { projectPath: string }): AgentTurn[]
}

interface ToolSpec {
  name: string
  write: boolean
  desc: string
  args: Record<string, string>
  cost?: boolean
}

export type PaidAuthMode = 'none' | 'once' | 'times' | 'always'

export interface PaidAuth {
  mode: PaidAuthMode
  remaining: number
}

export const AGENT_TOOLS: ToolSpec[] = [
  { name: 'project_status', write: false, desc: '查看项目当前进度：段/镜/提示词/成片数量，含缺图段与缺音色角色', args: {} },
  { name: 'list_segments', write: false, desc: '列出分段与镜头摘要', args: {} },
  { name: 'read_script', write: false, desc: '读取剧本正文前 2000 字', args: {} },
  {
    name: 'asset_gap',
    write: false,
    desc: '检查缺参考图的段（只读）：未绑定参考图或参考资产没有图片',
    args: { segmentNo: '可选，只看某一段（数字）' }
  },
  { name: 'voice_gap', write: false, desc: '检查缺音色样本的角色（只读），NPC 不参与音频分配', args: {} },
  { name: 'extract_script', write: true, desc: '对已导入剧本做结构化抽取（人物/场景/台词），会写库', args: {} },
  { name: 'generate_storyboard', write: true, desc: '按剧本生成 15s 分镜，会写库', args: {} },
  {
    name: 'rewrite_prompt',
    write: true,
    desc: '按指令改写某段提示词，会新增 rev',
    args: { no: '段号（数字）', instruction: '改写要求（字符串）' }
  },
  {
    name: 'generate_image',
    write: true,
    cost: true,
    desc: '调用生图接口生成一张图（付费/计费操作，必须已授权）',
    args: { prompt: '画面描述（字符串）', segmentNo: '可选，取本集某段的参考图（数字）' }
  },
  {
    name: 'generate_video',
    write: true,
    cost: true,
    desc: '对指定段范围建批次并真实出片（付费操作，必须已授权）',
    args: { segmentFrom: '起始段号', segmentTo: '结束段号' }
  }
]

function toolListText(): string {
  return AGENT_TOOLS.map((t) => `- ${t.name}${t.write ? '（写操作，需用户确认）' : ''}：${t.desc}`).join('\n')
}

function parseJson(text: string): {
  reply?: string
  proposal?: { tool?: string; args?: Record<string, unknown>; reason?: string }
  plan?: { tool?: string; args?: Record<string, unknown>; reason?: string }[]
} {
  const m = text.match(/\{[\s\S]*\}/)
  if (!m) return { reply: text.trim() }
  try {
    return JSON.parse(m[0]) as ReturnType<typeof parseJson>
  } catch {
    return { reply: text.trim() }
  }
}

function sessionFile(projectPath: string): string {
  const dir = join(projectPath, '助手')
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  return join(dir, '会话.json')
}

function loadTurns(projectPath: string): AgentTurn[] {
  const f = sessionFile(projectPath)
  try {
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf-8')) as AgentTurn[]) : []
  } catch {
    return []
  }
}

function saveTurns(projectPath: string, turns: AgentTurn[]): void {
  writeFileSync(sessionFile(projectPath), JSON.stringify(turns.slice(-100), null, 2), 'utf-8')
}

type Db = import('node:sqlite').DatabaseSync

/** appError 是普通对象（不是 Error 实例），直接 String() 会变成 [object Object]，必须读 message/code */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message
  if (typeof e === 'object' && e !== null) {
    const rec = e as Record<string, unknown>
    const message = typeof rec['message'] === 'string' ? rec['message'] : ''
    const code = typeof rec['code'] === 'string' ? rec['code'] : ''
    if (message && code) return `${message}（${code}）`
    if (message) return message
    if (code) return `执行失败：${code}`
    try {
      return JSON.stringify(e) ?? '未知错误'
    } catch {
      return '未知错误'
    }
  }
  return String(e)
}

function parseCast(raw: string | null): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? v.map(String) : []
  } catch {
    return []
  }
}

interface AssetGap {
  segmentNo: number
  reason: string
}

/** 集内段过滤：不传集 = 全项目（旧行为）；`OR episode_id IS NULL` 只兜底 v11 之前的手工旧行 */
function episodeSegFilter(episode: Episode | null): { sql: string; params: string[] } {
  return episode
    ? { sql: 'WHERE (s.episode_id = ? OR s.episode_id IS NULL)', params: [episode.id] }
    : { sql: '', params: [] }
}

/** 缺图段：未绑定参考图，或绑定的资产没有图片 */
function assetGaps(db: Db, episode: Episode | null = null): AssetGap[] {
  const filter = episodeSegFilter(episode)
  const segs = db
    .prepare(`SELECT s.no, s."cast" FROM segment s ${filter.sql} ORDER BY s.no`)
    .all(...filter.params) as { no: number; cast: string | null }[]
  const gaps: AssetGap[] = []
  for (const seg of segs) {
    const cast = parseCast(seg.cast)
    if (!cast.length) {
      gaps.push({ segmentNo: seg.no, reason: '未绑定参考图' })
      continue
    }
    for (const id of cast) {
      const asset = db.prepare('SELECT name, images FROM asset WHERE id = ?').get(id) as
        | { name: string; images: string | null }
        | undefined
      let images: unknown[] = []
      if (asset?.images) {
        try {
          const v = JSON.parse(asset.images) as unknown
          images = Array.isArray(v) ? v : []
        } catch {
          images = []
        }
      }
      if (!images.length) gaps.push({ segmentNo: seg.no, reason: `参考资产无图：${asset?.name ?? id}` })
    }
  }
  return gaps
}

interface VoiceGap {
  missing: { character: string; lines: number }[]
  npcSkipped: string[]
}

/** 缺音色样本：有台词但无可用样本（≥2s）的角色；NPC 按规则不分配，单列提示 */
function voiceGaps(db: Db, episode: Episode | null = null): VoiceGap {
  const filter = episodeSegFilter(episode)
  const speakers = db
    .prepare(
      `SELECT sh.speaker, COUNT(*) AS lines FROM shot sh JOIN segment s ON s.id = sh.segment_id
       ${filter.sql ? `${filter.sql} AND` : 'WHERE'} sh.speaker IS NOT NULL AND sh.speaker <> '' AND sh.speaker <> '未知'
       GROUP BY sh.speaker`
    )
    .all(...filter.params) as { speaker: string; lines: number }[]
  const usable = new Set(
    (
      db.prepare('SELECT character_id, sample_path, duration_s FROM voice_profile').all() as {
        character_id: string
        sample_path: string | null
        duration_s: number | null
      }[]
    )
      .filter((v) => v.sample_path && Number(v.duration_s) >= 2)
      .map((v) => v.character_id)
  )
  const importance = new Map(
    (db.prepare('SELECT name, importance FROM character').all() as { name: string; importance: string }[]).map((r) => [
      r.name,
      r.importance
    ])
  )
  const missing: { character: string; lines: number }[] = []
  const npcSkipped: string[] = []
  for (const s of speakers) {
    if (usable.has(s.speaker)) continue
    if (importance.get(s.speaker) === 'npc') npcSkipped.push(s.speaker)
    else missing.push({ character: s.speaker, lines: Number(s.lines) })
  }
  return { missing, npcSkipped }
}

const STOP_COMMANDS = new Set([
  '停止',
  '停',
  '停下',
  '停止执行',
  '停止计划',
  '停止当前计划',
  '终止',
  '终止执行',
  '取消',
  '取消执行',
  'stop',
  'cancel',
  'abort'
])

/** 只有整句就是停止指令时才拦截，避免把「停止生成第 3 段」误判为停止命令 */
function isStopCommand(message: string): boolean {
  const normalized = message.trim().replace(/[。！!～~，,\s]/g, '').toLowerCase()
  return STOP_COMMANDS.has(normalized)
}

export function createAgentService(deps: {
  getDb: (path: string) => unknown
  script: ScriptService
  storyboard: StoryboardService
  prompt: PromptService
  llmFor?: () => LlmLike
  image?: {
    generate(input: {
      projectPath: string
      prompt: string
      segmentNo?: number
      /** 当前集：按集解析段参考图；不传 = 默认集 */
      episodeId?: string
    }): Promise<{ path: string }>
  }
  videoRun?: (
    projectPath: string,
    args: { segmentFrom: number; segmentTo: number; episodeId?: string }
  ) => Promise<{ processed: number; failed: number }>
}): AgentService {
  function snapshot(projectPath: string, episodeId?: string): string {
    const db = dbOf(projectPath)
    const episode = resolveEpisode(db, episodeId)
    const filter = episodeSegFilter(episode)
    const seg = db
      .prepare(`SELECT s.no, s.requested_sec, s.status FROM segment s ${filter.sql} ORDER BY s.no`)
      .all(...filter.params) as { no: number; requested_sec: number | null; status: string }[]
    const shots = Number(
      (
        db
          .prepare(`SELECT COUNT(*) AS c FROM shot sh JOIN segment s ON s.id = sh.segment_id ${filter.sql}`)
          .get(...filter.params) as { c: number }
      ).c
    )
    const prompts = Number(
      (
        db
          .prepare(
            `SELECT COUNT(DISTINCT pr.segment_id) AS c FROM prompt_rev pr JOIN segment s ON s.id = pr.segment_id ${filter.sql}`
          )
          .get(...filter.params) as { c: number }
      ).c
    )
    const gens = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS c FROM generation g JOIN segment s ON s.id = g.segment_id
             ${filter.sql ? `${filter.sql} AND` : 'WHERE'} g.state = 'done'`
          )
          .get(...filter.params) as { c: number }
      ).c
    )
    const assets = Number((db.prepare('SELECT COUNT(*) AS c FROM asset').get() as { c: number }).c)
    const gaps = assetGaps(db, episode)
    const voices = Number((db.prepare('SELECT COUNT(*) AS c FROM voice_profile').get() as { c: number }).c)
    const vg = voiceGaps(db, episode)
    const lines = [
      episode ? `当前集：第 ${String(episode.no).padStart(2, '0')} 集「${episode.title}」` : '当前集：未指定',
      `段数 ${seg.length}，镜数 ${shots}，有提示词的段 ${prompts}，成片 ${gens}`,
      `资产 ${assets} 张（项目级共享）；本集缺图段：${gaps.length ? gaps.map((g) => `段${g.segmentNo}（${g.reason}）`).join('、') : '无'}`,
      `音色 ${voices} 个；本集缺样本角色：${
        vg.missing.length ? vg.missing.map((m) => `${m.character}（${m.lines} 句）`).join('、') : '无'
      }${vg.npcSkipped.length ? `；NPC 不分配：${vg.npcSkipped.join('、')}` : ''}`
    ]
    if (seg.length) {
      lines.push('分段：', ...seg.slice(0, 20).map((s) => `- 段${s.no} ${s.requested_sec ?? '?'}s ${s.status}`))
    }
    return lines.join('\n')
  }

  function dbOf(projectPath: string): Db {
    const db = deps.getDb(projectPath) as Db | null
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  /** 读本集剧本正文：优先该集的 script_doc；默认集仍可回退到旧的扁平 剧本/正文.md */
  function readScriptText(
    db: Db,
    projectPath: string,
    episode: Episode | null
  ): { ok: true; text: string } | { ok: false; message: string } {
    if (!episode) return { ok: false, message: '还没有导入剧本正文。' }
    const row = db
      .prepare(
        'SELECT structured FROM script_doc WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL ORDER BY rowid DESC LIMIT 1'
      )
      .get(episode.id) as { structured: string } | undefined
    if (row) {
      try {
        const parsed = JSON.parse(String(row.structured)) as { raw?: unknown }
        const text = typeof parsed.raw === 'string' ? parsed.raw.trim() : ''
        if (text) return { ok: true, text }
      } catch {
        /* 坏数据回退到下面的默认集文件 */
      }
    }
    if (!isDefaultEpisode(db, episode)) {
      return { ok: false, message: `第 ${episode.no} 集还没有导入剧本。` }
    }
    const file = join(projectPath, '剧本', '正文.md')
    if (!existsSync(file)) return { ok: false, message: '还没有导入剧本正文。' }
    const text = readFileSync(file, 'utf-8').trim()
    if (!text) return { ok: false, message: '剧本正文为空。' }
    return { ok: true, text }
  }

  function runReadOnly(
    projectPath: string,
    tool: string,
    args: Record<string, unknown>,
    episodeId?: string
  ): string {
    if (tool === 'project_status') return snapshot(projectPath, episodeId)
    const db = dbOf(projectPath)
    const episode = resolveEpisode(db, episodeId)
    const filter = episodeSegFilter(episode)
    if (tool === 'list_segments') {
      const rows = db
        .prepare(
          `SELECT s.no, s.requested_sec, s.status, s."cast",
                  (SELECT COUNT(*) FROM shot WHERE segment_id = s.id) AS shots
           FROM segment s ${filter.sql} ORDER BY s.no`
        )
        .all(...filter.params) as { no: number; requested_sec: number | null; status: string; cast: string | null; shots: number }[]
      if (!rows.length) return '还没有分段。'
      return rows
        .map(
          (r) =>
            `段${r.no} ${r.requested_sec ?? '?'}s ${r.status}，镜 ${Number(r.shots)}，参考 ${parseCast(r.cast).length} 张`
        )
        .join('\n')
    }
    if (tool === 'read_script') {
      const read = readScriptText(db, projectPath, episode)
      if (!read.ok) return read.message
      return `${read.text.slice(0, 2000)}${read.text.length > 2000 ? '\n……（已截断，仅显示前 2000 字）' : ''}`
    }
    if (tool === 'asset_gap') {
      const raw = args['segmentNo']
      const only = raw === undefined || raw === null || raw === '' ? null : Number(raw)
      if (only !== null && !Number.isFinite(only)) throw appError('validate', 'VALIDATION', '段号必须是数字')
      const gaps = assetGaps(db, episode).filter((g) => only === null || g.segmentNo === only)
      if (!gaps.length) return only === null ? '缺图段：无' : `段${only} 不缺参考图。`
      return [`缺图段 ${gaps.length} 处：`, ...gaps.map((g) => `- 段${g.segmentNo}：${g.reason}`)].join('\n')
    }
    if (tool === 'voice_gap') {
      const vg = voiceGaps(db, episode)
      const lines = [
        vg.missing.length
          ? `缺样本角色 ${vg.missing.length} 个：${vg.missing.map((m) => `${m.character}（${m.lines} 句）`).join('、')}`
          : '缺样本角色：无'
      ]
      if (vg.npcSkipped.length) lines.push(`NPC 不分配（可忽略）：${vg.npcSkipped.join('、')}`)
      return lines.join('\n')
    }
    throw appError('validate', 'VALIDATION', `工具未实现：${tool}`)
  }

  const activeRuns = new Map<string, string>()
  const stopRequests = new Set<string>()

  function requestStop(projectPath: string, runId?: string): { cancelled: boolean } {
    if (runId) {
      stopRequests.add(runId)
      const active = activeRuns.get(projectPath)
      return { cancelled: active === undefined || active === runId }
    }
    const active = activeRuns.get(projectPath)
    if (!active) return { cancelled: false }
    stopRequests.add(active)
    return { cancelled: true }
  }

  const authKey = 'agent.paid.mode'
  const remainKey = 'agent.paid.remaining'
  const authOf = (projectPath: string): PaidAuth => {
    const db = deps.getDb(projectPath) as import('node:sqlite').DatabaseSync | null
    if (!db) return { mode: 'none', remaining: 0 }
    const mode = (db.prepare('SELECT value FROM setting WHERE key = ?').get(authKey) as { value: string } | undefined)?.value
    const remaining = Number(
      (db.prepare('SELECT value FROM setting WHERE key = ?').get(remainKey) as { value: string } | undefined)?.value ?? 0
    )
    if (mode === 'always') return { mode: 'always', remaining: -1 }
    if (mode === 'times' && remaining > 0) return { mode: 'times', remaining }
    if (mode === 'once') return { mode: 'once', remaining: 1 }
    return { mode: 'none', remaining: 0 }
  }

  const consumeAuth = (projectPath: string): void => {
    const db = deps.getDb(projectPath) as import('node:sqlite').DatabaseSync | null
    if (!db) return
    const a = authOf(projectPath)
    const set = (k: string, v: string): void => {
      db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v)
    }
    if (a.mode === 'once') set(authKey, 'none')
    else if (a.mode === 'times') {
      const left = a.remaining - 1
      if (left <= 0) set(authKey, 'none')
      else set(remainKey, String(left))
    }
  }

  async function executeTool(input: {
    projectPath: string
    tool: string
    args: Record<string, unknown>
    episodeId?: string
  }): Promise<{ summary: string }> {
    const { projectPath, tool, args, episodeId } = input
    const spec = AGENT_TOOLS.find((t) => t.name === tool)
    if (!spec) throw appError('validate', 'VALIDATION', `未知工具：${tool}`)
    // 先定集：显式集不存在直接报错，避免写操作落到默认集
    const db = dbOf(projectPath)
    const episode = resolveEpisode(db, episodeId)
    const scopedEpisodeId = episode?.id
    if (!spec.write) return { summary: runReadOnly(projectPath, tool, args, scopedEpisodeId) }
    if (spec.cost) {
      const a = authOf(projectPath)
      if (a.mode === 'none') {
        throw appError('validate', 'VALIDATION', '付费操作需要授权：请在助手卡片选择「单次授权」或「多次授权」')
      }
    }
    if (tool === 'extract_script') {
      const r = await deps.script.extract({
        projectPath,
        episodeId: scopedEpisodeId,
        llm: deps.llmFor ? deps.llmFor() : (null as never)
      })
      return { summary: `抽取完成：人物 ${r.characters.length}，台词 ${r.dialogue.length}` }
    }
    if (tool === 'generate_storyboard') {
      const r = await deps.storyboard.generate({
        projectPath,
        episodeId: scopedEpisodeId,
        llm: deps.llmFor ? deps.llmFor() : (null as never),
        mode: 'all'
      })
      return { summary: `分镜完成：${r.segments ?? 0} 段` }
    }
    if (tool === 'rewrite_prompt') {
      const no = Number(args['no'])
      const instruction = String(args['instruction'] ?? '')
      if (!no || !instruction) throw appError('validate', 'VALIDATION', '需要段号与改写要求')
      const r = await deps.prompt.rewrite({
        projectPath,
        episodeId: scopedEpisodeId,
        no,
        instruction,
        llm: deps.llmFor ? deps.llmFor() : (null as never)
      })
      return { summary: `第 ${r.no} 段已改写为 rev${r.rev}` }
    }
    if (tool === 'generate_image') {
      const prompt = String(args['prompt'] ?? '').trim()
      if (!prompt) throw appError('validate', 'VALIDATION', '需要图片描述 prompt')
      if (!deps.image) throw appError('local', 'NOT_FOUND', '未配置生图通道')
      const rawSeg = args['segmentNo']
      const segmentNo = rawSeg === undefined || rawSeg === null || rawSeg === '' ? undefined : Number(rawSeg)
      if (segmentNo !== undefined && !Number.isFinite(segmentNo)) {
        throw appError('validate', 'VALIDATION', '段号必须是数字')
      }
      const r = await deps.image.generate({
        projectPath,
        prompt,
        ...(segmentNo !== undefined ? { segmentNo } : {}),
        ...(scopedEpisodeId ? { episodeId: scopedEpisodeId } : {})
      })
      consumeAuth(projectPath)
      return { summary: `已生成图片：${r.path}` }
    }
    if (tool === 'generate_video') {
      const from = Number(args['segmentFrom'])
      const to = Number(args['segmentTo'])
      if (!from || !to || to < from) throw appError('validate', 'VALIDATION', '需要段范围（segmentFrom/segmentTo）')
      if (!deps.videoRun) throw appError('local', 'NOT_FOUND', '未配置视频通道')
      const r = await deps.videoRun(projectPath, {
        segmentFrom: from,
        segmentTo: to,
        ...(scopedEpisodeId ? { episodeId: scopedEpisodeId } : {})
      })
      consumeAuth(projectPath)
      return { summary: `视频批次完成：成功 ${r.processed}，失败 ${r.failed}` }
    }
    throw appError('validate', 'VALIDATION', `工具未实现：${tool}`)
  }

  return {
    paidAuth({ projectPath }) {
      return authOf(projectPath)
    },

    grantPaid({ projectPath, mode, times }) {
      const db = deps.getDb(projectPath) as import('node:sqlite').DatabaseSync | null
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const set = (k: string, v: string): void => {
        db.prepare('INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v)
      }
      if (mode === 'times') {
        const n = Math.max(1, Math.min(99, Math.floor(times ?? 5)))
        set(authKey, 'times')
        set(remainKey, String(n))
        return { mode: 'times', remaining: n }
      }
      if (mode === 'once') {
        set(authKey, 'once')
        set(remainKey, '1')
        return { mode: 'once', remaining: 1 }
      }
      set(authKey, 'always')
      set(remainKey, '0')
      return { mode: 'always', remaining: -1 }
    },

    cancelPlan({ projectPath, runId }) {
      return requestStop(projectPath, runId)
    },

    async chat({ projectPath, message, llm, episodeId }) {
      if (!message.trim()) throw appError('validate', 'VALIDATION', '消息不能为空')
      // 停止指令不交给 LLM：直接置取消标志，正在执行的计划会在下一步骤前停下
      if (isStopCommand(message)) {
        const { cancelled } = requestStop(projectPath)
        const reply = cancelled ? '已停止当前计划，剩余步骤不再执行。' : '当前没有正在执行的计划。'
        const turns = loadTurns(projectPath)
        const now = new Date().toISOString()
        turns.push({ role: 'user', content: message, at: now })
        turns.push({ role: 'assistant', content: reply, at: now })
        saveTurns(projectPath, turns)
        return { reply, proposal: null, plan: null }
      }
      if (!llm.complete) throw appError('run', 'PROVIDER_ERROR', '当前 LLM 不支持对话')
      const turns = loadTurns(projectPath)
      const db = dbOf(projectPath)
      const episode = resolveEpisode(db, episodeId)
      const snap = snapshot(projectPath, episodeId)
      const episodeLine = episode
        ? `当前集：第 ${String(episode.no).padStart(2, '0')} 集「${episode.title}」。所有工具（读写、缺图/缺音色检查、生图/生视频）都作用在这一集，用户说的段号都是本集段号。`
        : '当前集：未指定（默认第 1 集）。'
      const system = [
        '你是导演台的执行助手。只回答与本项目生产有关的问题。',
        episodeLine,
        '可用工具：',
        toolListText(),
        '规则：',
        '1. 读操作可以直接执行；写操作必须给出 proposal，等用户点确认后才执行。',
        '2. 单步任务用 proposal；用户明确要求连续跑多步时用 plan 数组（最多 4 步，按顺序执行）。',
        '3. 生图/视频属于付费工具（generate_image / generate_video），可以提议，但执行必须用户授权；不要假装已执行。',
        '4. 写操作只在用户确认后执行，不要在 reply 里假装已经执行。',
        '5. 需要判断缺图或缺音色时，先调只读工具 asset_gap / voice_gap 检查，再给出下一步建议。',
        '6. 用户问「当前第几集」时，直接按上面「当前集」回答，不要猜。',
        '软件使用教程（用户问怎么用、在哪操作时按下面回答，不要编造功能）：',
        '- 项目：首页新建/打开；数据全部存本地。',
        '- 剧本：导入 txt/md 或载入内置测试剧本 → 结构化抽取（角色/场景/台词/道具提示词/年代国家）。',
        '- 角色库：生成角色设定图（一张 2:3：上半面部特写、下半正面/侧面/背面三视图）；外形提示词可改；NPC 可一键生成；旁白只提供音色。',
        '- 资产：导入外部参考图；生成场景/物品图；一键生成缺失；夜景以白天图为参考做图生图。',
        '- 音色：上传 8s 以上样本（建议 10s，文件选择或拖入）；旁白可复用主角音色。',
        '- 分镜：15s 容器的时间线，镜头可编辑；生成时长=内容时长+1s，封顶 15s。',
        '- 提示词：每段渲染提示词，自动带角色/场景/道具参考图与音色。',
        '- 生成：需 RunningHub 工作流档案；每段可单条生成；缺参考图会提醒。',
        '- 设置：文本模型/生图/生视频分开配置，可设网络代理与 API Key。',
        '- 生图/生视频是付费操作，必须用户授权后才执行。',
        '输出必须是 JSON：{"reply":"给用户看的中文说明","proposal":{"tool":"工具名","args":{},"reason":"为什么"} 或 null,' +
          '"plan":[{"tool":"","args":{},"reason":""}] 或 null}'
      ].join('\n')
      const history = turns
        .slice(-10)
        .map((t) => `${t.role === 'user' ? '用户' : '助手'}：${t.content}`)
        .join('\n')
      const user = `项目现状：\n${snap}\n\n最近对话：\n${history || '（无）'}\n\n用户这次说：${message}`
      const res = await llm.complete({ system, messages: [{ role: 'user', content: user }] })
      if (!res.ok) throw res.error
      const parsed = parseJson(res.data)
      const reply = parsed.reply?.trim() || '（没有返回内容）'
      let proposal: AgentProposal | null = null
      const p = parsed.proposal
      if (p?.tool && AGENT_TOOLS.some((t) => t.name === p.tool)) {
        proposal = { tool: p.tool, args: p.args ?? {}, reason: p.reason ?? '' }
      }
      const plan: AgentPlanStep[] = (parsed.plan ?? [])
        .filter((x) => x?.tool && AGENT_TOOLS.some((t) => t.name === x.tool))
        .slice(0, 4)
        .map((x) => ({ tool: x.tool!, args: x.args ?? {}, reason: x.reason ?? '' }))
      const now = new Date().toISOString()
      turns.push({ role: 'user', content: message, at: now })
      const planText = plan.length ? `\n[计划] ${plan.map((x) => x.tool).join(' → ')}` : ''
      turns.push({
        role: 'assistant',
        content: reply + (proposal ? `\n[建议执行] ${proposal.tool}` : '') + planText,
        at: now
      })
      saveTurns(projectPath, turns)
      return { reply, proposal, plan: plan.length ? plan : null }
    },

    execute(input) {
      return executeTool(input)
    },

    async runPlan({ projectPath, steps, runId, episodeId }) {
      if (!steps.length) throw appError('validate', 'VALIDATION', '计划为空')
      if (steps.length > 6) throw appError('validate', 'VALIDATION', '一个计划最多 6 步')
      // 计划开始就锁定集：中途切集不影响已经在跑的计划
      const planEpisode = resolveEpisode(dbOf(projectPath), episodeId)
      const scopedEpisodeId = planEpisode?.id
      const id = runId?.trim() || randomUUID()
      const running = activeRuns.get(projectPath)
      if (running && running !== id) throw appError('validate', 'VALIDATION', '已有计划正在执行，请先停止当前计划')
      activeRuns.set(projectPath, id)
      const total = steps.length
      const results: AgentPlanStepResult[] = []
      let stopped = false
      try {
        for (let i = 0; i < total; i++) {
          const step = steps[i]!
          // 每一步执行前检查取消标志：已停止则不再执行剩余步骤
          if (stopRequests.has(id)) {
            stopped = true
            break
          }
          const stepResult: AgentPlanStepResult = {
            index: i + 1,
            total,
            tool: step.tool,
            reason: step.reason,
            ok: false,
            state: 'failed',
            summary: ''
          }
          if (!AGENT_TOOLS.some((t) => t.name === step.tool)) {
            stepResult.summary = `未知工具：${step.tool}`
            results.push(stepResult)
            break
          }
          try {
            const r = await executeTool({ projectPath, tool: step.tool, args: step.args, episodeId: scopedEpisodeId })
            results.push({ ...stepResult, ok: true, state: 'done', summary: r.summary })
          } catch (e) {
            results.push({ ...stepResult, summary: errorText(e) })
            break
          }
        }
      } finally {
        if (activeRuns.get(projectPath) === id) activeRuns.delete(projectPath)
        stopRequests.delete(id)
      }
      if (stopped) {
        for (let i = results.length; i < total; i++) {
          const step = steps[i]!
          results.push({
            index: i + 1,
            total,
            tool: step.tool,
            reason: step.reason,
            ok: false,
            state: 'skipped',
            summary: '已停止，未执行'
          })
        }
      }
      const okCount = results.filter((r) => r.state === 'done').length
      const completed = !stopped && results.length === total && okCount === total
      const headline = stopped
        ? `计划已停止（${okCount}/${total} 步完成）`
        : completed
          ? `计划完成（${total} 步）`
          : `计划中断（${okCount}/${total} 步完成）`
      const detail = results.map(
        (r) => `${r.index}/${r.total} ${r.tool} ${r.state === 'done' ? '✓' : r.state === 'failed' ? '✗' : '—'} ${r.summary}`
      )
      const summary = [headline, ...detail].join('\n')
      const turns = loadTurns(projectPath)
      turns.push({
        role: 'assistant',
        content: `[计划执行] ${summary}`,
        at: new Date().toISOString()
      })
      saveTurns(projectPath, turns)
      return { runId: id, results, stopped, completed, summary }
    },

    history({ projectPath }) {
      return loadTurns(projectPath)
    }
  }
}
