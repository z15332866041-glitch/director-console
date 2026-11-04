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

export interface AgentService {
  chat(input: { projectPath: string; message: string; llm: LlmLike }): Promise<{ reply: string; proposal: AgentProposal | null }>
  execute(input: { projectPath: string; tool: string; args: Record<string, unknown> }): Promise<{ summary: string }>
  history(input: { projectPath: string }): AgentTurn[]
}

interface ToolSpec {
  name: string
  write: boolean
  desc: string
  args: Record<string, string>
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
  }
]

function toolListText(): string {
  return AGENT_TOOLS.map((t) => `- ${t.name}${t.write ? '（写操作，需用户确认）' : ''}：${t.desc}`).join('\n')
}

function parseJson(text: string): { reply?: string; proposal?: { tool?: string; args?: Record<string, unknown>; reason?: string } } {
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

  return {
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
        '2. 一次最多提出一个 proposal；不确定就只回答文字。',
        '3. 涉及花钱（生图/视频）不在本轮工具范围内，直接告诉用户去对应页面操作。',
        '输出必须是 JSON：{"reply":"给用户看的中文说明","proposal":{"tool":"工具名","args":{},"reason":"为什么"} 或 null}'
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
      const now = new Date().toISOString()
      turns.push({ role: 'user', content: message, at: now })
      turns.push({ role: 'assistant', content: reply + (proposal ? `\n[建议执行] ${proposal.tool}` : ''), at: now })
      saveTurns(projectPath, turns)
      return { reply, proposal }
    },

    async execute({ projectPath, tool, args }) {
      const spec = AGENT_TOOLS.find((t) => t.name === tool)
      if (!spec) throw appError('validate', 'VALIDATION', `未知工具：${tool}`)
      if (!spec.write) throw appError('validate', 'VALIDATION', '该工具是只读的，直接问即可')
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
      throw appError('validate', 'VALIDATION', `工具未实现：${tool}`)
    },

    history({ projectPath }) {
      return loadTurns(projectPath)
    }
  }
}
