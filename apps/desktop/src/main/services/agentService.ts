import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appError } from '@dc/contracts'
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

export interface AgentService {
  chat(input: {
    projectPath: string
    message: string
    llm: LlmLike
  }): Promise<{ reply: string; proposal: AgentProposal | null; plan: AgentPlanStep[] | null }>
  paidAuth(input: { projectPath: string }): PaidAuth
  grantPaid(input: { projectPath: string; mode: Exclude<PaidAuthMode, 'none'>; times?: number }): PaidAuth
  execute(input: { projectPath: string; tool: string; args: Record<string, unknown> }): Promise<{ summary: string }>
  runPlan(input: { projectPath: string; steps: AgentPlanStep[] }): Promise<{ results: { tool: string; ok: boolean; summary: string }[] }>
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
  { name: 'project_status', write: false, desc: '查看项目当前进度：段/镜/提示词/成片数量', args: {} },
  { name: 'list_segments', write: false, desc: '列出分段与镜头摘要', args: {} },
  { name: 'read_script', write: false, desc: '读取剧本正文前 2000 字', args: {} },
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
    args: { prompt: '画面描述（字符串）' }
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

export function createAgentService(deps: {
  getDb: (path: string) => unknown
  script: ScriptService
  storyboard: StoryboardService
  prompt: PromptService
  llmFor?: () => LlmLike
  image?: { generate(input: { projectPath: string; prompt: string; segmentNo?: number }): Promise<{ path: string }> }
  videoRun?: (projectPath: string, args: { segmentFrom: number; segmentTo: number }) => Promise<{ processed: number; failed: number }>
}): AgentService {
  function snapshot(projectPath: string): string {
    const db = deps.getDb(projectPath) as import('node:sqlite').DatabaseSync | null
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    const seg = db.prepare('SELECT no, requested_sec, status FROM segment ORDER BY no').all() as {
      no: number
      requested_sec: number | null
      status: string
    }[]
    const shots = Number((db.prepare('SELECT COUNT(*) AS c FROM shot').get() as { c: number }).c)
    const prompts = Number((db.prepare('SELECT COUNT(DISTINCT segment_id) AS c FROM prompt_rev').get() as { c: number }).c)
    const gens = Number((db.prepare("SELECT COUNT(*) AS c FROM generation WHERE state = 'done'").get() as { c: number }).c)
    const assets = Number((db.prepare('SELECT COUNT(*) AS c FROM asset').get() as { c: number }).c)
    const noRefSegs = seg.filter((s) => {
      const row = db.prepare('SELECT "cast" FROM segment WHERE no = ?').get(s.no) as { cast: string | null } | undefined
      const cast = row?.cast ? (JSON.parse(row.cast) as string[]) : []
      return cast.length === 0
    })
    const voices = Number((db.prepare('SELECT COUNT(*) AS c FROM voice_profile').get() as { c: number }).c)
    const speakers = db
      .prepare("SELECT DISTINCT speaker FROM shot WHERE speaker IS NOT NULL AND speaker <> ''")
      .all() as { speaker: string }[]
    const voiceChars = new Set(
      (db.prepare('SELECT character_id FROM voice_profile').all() as { character_id: string }[]).map((v) => v.character_id)
    )
    const missingVoices = speakers.map((s) => s.speaker).filter((c) => !voiceChars.has(c))
    const lines = [
      `段数 ${seg.length}，镜数 ${shots}，有提示词的段 ${prompts}，成片 ${gens}`,
      `资产 ${assets} 张；未绑参考图的段：${noRefSegs.length ? noRefSegs.map((s) => `段${s.no}`).join('、') : '无'}`,
      `音色 ${voices} 个；缺样本角色：${missingVoices.length ? missingVoices.join('、') : '无'}`
    ]
    if (seg.length) {
      lines.push('分段：', ...seg.slice(0, 20).map((s) => `- 段${s.no} ${s.requested_sec ?? '?'}s ${s.status}`))
    }
    return lines.join('\n')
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

    async chat({ projectPath, message, llm }) {
      if (!message.trim()) throw appError('validate', 'VALIDATION', '消息不能为空')
      if (!llm.complete) throw appError('run', 'PROVIDER_ERROR', '当前 LLM 不支持对话')
      const turns = loadTurns(projectPath)
      const snap = snapshot(projectPath)
      const system = [
        '你是导演台的执行助手。只回答与本项目生产有关的问题。',
        '可用工具：',
        toolListText(),
        '规则：',
        '1. 读操作可以直接执行；写操作必须给出 proposal，等用户点确认后才执行。',
        '2. 单步任务用 proposal；用户明确要求连续跑多步时用 plan 数组（最多 4 步，按顺序执行）。',
        '3. 生图/视频属于付费工具（generate_image / generate_video），可以提议，但执行必须用户授权；不要假装已执行。',
        '4. 写操作只在用户确认后执行，不要在 reply 里假装已经执行。',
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

    async execute({ projectPath, tool, args }) {
      const spec = AGENT_TOOLS.find((t) => t.name === tool)
      if (!spec) throw appError('validate', 'VALIDATION', `未知工具：${tool}`)
      if (!spec.write) throw appError('validate', 'VALIDATION', '该工具是只读的，直接问即可')
      if (spec.cost) {
        const a = authOf(projectPath)
        if (a.mode === 'none') {
          throw appError('validate', 'VALIDATION', '付费操作需要授权：请在助手卡片选择「单次授权」或「多次授权」')
        }
      }
      if (tool === 'extract_script') {
        const r = await deps.script.extract({ projectPath, llm: deps.llmFor ? deps.llmFor() : (null as never) })
        return { summary: `抽取完成：人物 ${r.characters.length}，台词 ${r.dialogue.length}` }
      }
      if (tool === 'generate_storyboard') {
        const r = await deps.storyboard.generate({ projectPath, llm: deps.llmFor ? deps.llmFor() : (null as never), mode: 'all' })
        return { summary: `分镜完成：${r.segments ?? 0} 段` }
      }
      if (tool === 'rewrite_prompt') {
        const no = Number(args['no'])
        const instruction = String(args['instruction'] ?? '')
        if (!no || !instruction) throw appError('validate', 'VALIDATION', '需要段号与改写要求')
        const r = await deps.prompt.rewrite({ projectPath, no, instruction, llm: deps.llmFor ? deps.llmFor() : (null as never) })
        return { summary: `第 ${r.no} 段已改写为 rev${r.rev}` }
      }
      if (tool === 'generate_image') {
        const prompt = String(args['prompt'] ?? '').trim()
        if (!prompt) throw appError('validate', 'VALIDATION', '需要图片描述 prompt')
        if (!deps.image) throw appError('local', 'NOT_FOUND', '未配置生图通道')
        const r = await deps.image.generate({ projectPath, prompt })
        consumeAuth(projectPath)
        return { summary: `已生成图片：${r.path}` }
      }
      if (tool === 'generate_video') {
        const from = Number(args['segmentFrom'])
        const to = Number(args['segmentTo'])
        if (!from || !to || to < from) throw appError('validate', 'VALIDATION', '需要段范围（segmentFrom/segmentTo）')
        if (!deps.videoRun) throw appError('local', 'NOT_FOUND', '未配置视频通道')
        const r = await deps.videoRun(projectPath, { segmentFrom: from, segmentTo: to })
        consumeAuth(projectPath)
        return { summary: `视频批次完成：成功 ${r.processed}，失败 ${r.failed}` }
      }
      throw appError('validate', 'VALIDATION', `工具未实现：${tool}`)
    },

    async runPlan({ projectPath, steps }) {
      if (!steps.length) throw appError('validate', 'VALIDATION', '计划为空')
      if (steps.length > 6) throw appError('validate', 'VALIDATION', '一个计划最多 6 步')
      const results: { tool: string; ok: boolean; summary: string }[] = []
      for (const step of steps) {
        const spec = AGENT_TOOLS.find((t) => t.name === step.tool)
        if (!spec || !spec.write) {
          results.push({ tool: step.tool, ok: false, summary: '不在可执行白名单（或只读）' })
          break
        }
        try {
          const r = await this.execute({ projectPath, tool: step.tool, args: step.args })
          results.push({ tool: step.tool, ok: true, summary: r.summary })
        } catch (e) {
          results.push({ tool: step.tool, ok: false, summary: e instanceof Error ? e.message : String(e) })
          break
        }
      }
      const turns = loadTurns(projectPath)
      turns.push({
        role: 'assistant',
        content: `[计划执行] ${results.map((r) => `${r.tool}:${r.ok ? 'OK' : 'FAIL'}`).join(' → ')}`,
        at: new Date().toISOString()
      })
      saveTurns(projectPath, turns)
      return { results }
    },

    history({ projectPath }) {
      return loadTurns(projectPath)
    }
  }
}
