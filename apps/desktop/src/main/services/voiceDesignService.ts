import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import type { MinimaxAudioClient } from '@dc/adapters'
import { NARRATOR_NAME } from '@dc/core'
import type { VoiceService } from './voiceService'
import { commitAll } from './workspaceService'

/**
 * 音色设计（参考音生成）服务。
 *
 * 链路：propose（六维 prompt + 试听文本）→ design（调 voice_design ×N，候选落盘）→ adopt（voice.add 入库）。
 * 硬约束：
 * - 只用试听音频，永不调 t2a_v2（本服务没有任何合成入口）；
 * - 全程不重新合成、不激活 voice_id，所以不会产生 ¥9.9/音色的费用；
 * - 时长由调用方传入（renderer 用 Audio.loadedmetadata 测得），adopt 时校验 2–15s。
 */

export type VoiceDesignCandidateStatus = 'candidate' | 'adopted' | 'discarded' | 'expired'

export interface VoiceBrief {
  persona: string
  ageFeel: string
  gender: '男' | '女'
  pitch: string
  timbre: string[]
  resonance: string
  breath: string
  articulation: string
  accent: string
  tail: string
  emotionBase: string
  pace: string
  energy: string
  scene: string
  anchor: string
}

export interface VoiceDesignProposal {
  characterId: string
  prompt: string
  previewText: string
  estimatedSec: number
  brief: VoiceBrief
  /** stored = 角色卡已有（可能手改）；template = 本地模板；mixed = 只有一部分 */
  source: 'stored' | 'template' | 'mixed'
}

export interface VoiceDesignCandidate {
  id: string
  projectId: string
  characterId: string
  prompt: string
  previewText: string
  voiceId: string
  trialPath: string | null
  durationSec: number | null
  status: VoiceDesignCandidateStatus
  activatedAt: string | null
  createdAt: string
}

export interface AdoptResult {
  sampleId: string
  voiceId: string
  characterId: string
  trialPath: string | null
  durationSec: number
  profile: {
    provider: string
    voiceId: string
    designPrompt: string
    previewText: string
  }
}

export interface VoiceDesignService {
  propose(input: { projectPath: string; characterId: string }): VoiceDesignProposal
  design(input: {
    projectPath: string
    characterId: string
    prompt: string
    previewText: string
    count?: number
    /** 设计时所在的集：只用于用量台账归属 */
    episodeId?: string
  }): Promise<VoiceDesignCandidate[]>
  adopt(input: { projectPath: string; candidateId: string; durationSec: number }): AdoptResult
  discard(input: { projectPath: string; candidateId: string }): { discarded: boolean }
  list(input: { projectPath: string; characterId?: string }): VoiceDesignCandidate[]
  prune(input: { projectPath: string }): { removed: number }
}

export interface VoiceDesignDeps {
  getDb: (path: string) => DatabaseSync | null
  voice: VoiceService
  /** 惰性取适配器：没配 key 时只在真正设计时抛错，不影响打开角色页 */
  getAudio: () => MinimaxAudioClient
  /** 同一服务实例两次设计请求的最小间隔（MiniMax 限流 10 RPM → 6000ms，留余量） */
  minIntervalMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** 候选保留天数（prune），默认 7 天 */
  keepDays?: number
  /** 每次 design 结束后记一条用量（次数 = 实际生成候选数）；episodeId 由调用方按当前集传入 */
  onUsage?: (info: {
    projectPath: string
    characterId: string
    count: number
    episodeId: string | null
  }) => void
}

const DEFAULT_COUNT = 3
const MAX_COUNT = 3
const DEFAULT_KEEP_DAYS = 7
const RATE_LIMIT_GAP_MS = 6000

const PROVIDER_ID = 'minimax'

interface CharacterVoiceRow {
  id: string
  name: string
  importance: string
  appearance: string | null
  notes: string | null
  isNarrator: boolean
  voicePrompt: string | null
  voicePreview: string | null
}

function dbOf(db: DatabaseSync | null): DatabaseSync {
  if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
  return db
}

function characterOf(db: DatabaseSync, ref: string): CharacterVoiceRow {
  const key = String(ref ?? '').trim()
  if (!key) throw appError('validate', 'VALIDATION', '角色不能为空')
  const row = db
    .prepare(
      'SELECT id, name, importance, appearance, notes, is_narrator, voice_prompt, voice_preview FROM character WHERE id = ? OR name = ? ORDER BY (name = ?) DESC LIMIT 1'
    )
    .get(key, key, key) as Record<string, unknown> | undefined
  if (!row) throw appError('validate', 'NOT_FOUND', `找不到角色：${key}`)
  return {
    id: String(row['id']),
    name: String(row['name']),
    importance: String(row['importance'] ?? 'support'),
    appearance: (row['appearance'] as string | null) ?? null,
    notes: (row['notes'] as string | null) ?? null,
    isNarrator: Number(row['is_narrator'] ?? 0) === 1 || String(row['name']) === NARRATOR_NAME,
    voicePrompt: (row['voice_prompt'] as string | null) ?? null,
    voicePreview: (row['voice_preview'] as string | null) ?? null
  }
}

function candidateOf(row: Record<string, unknown>): VoiceDesignCandidate {
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    characterId: String(row['character_id']),
    prompt: String(row['prompt']),
    previewText: String(row['preview_text']),
    voiceId: String(row['voice_id']),
    trialPath: (row['trial_path'] as string | null) ?? null,
    durationSec: row['duration_s'] === null || row['duration_s'] === undefined ? null : Number(row['duration_s']),
    status: String(row['status']) as VoiceDesignCandidateStatus,
    activatedAt: (row['activated_at'] as string | null) ?? null,
    createdAt: String(row['created_at'])
  }
}

/** 角色名进文件名：去掉 Windows/POSIX 非法字符。 */
export function safeFilePart(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim() || 'character'
}

/** 按文件头嗅探音频格式，返回落盘扩展名；认不出时按 mp3 处理（MiniMax 通常返回 mp3）。 */
export function audioExtOf(buf: Buffer): string {
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return 'wav'
  if (buf.length >= 3 && buf.toString('ascii', 0, 3) === 'ID3') return 'mp3'
  if (buf.length >= 2 && buf[0] === 0xff && ((buf[1] ?? 0) & 0xe0) === 0xe0) return 'mp3'
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'OggS') return 'ogg'
  if (buf.length >= 8 && buf.toString('ascii', 4, 8) === 'ftyp') return 'm4a'
  if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'fLaC') return 'flac'
  return 'mp3'
}

function charCount(text: string): number {
  return Array.from(text).length
}

function hashOf(text: string): number {
  let h = 2166136261
  for (const ch of text) {
    h ^= ch.codePointAt(0) ?? 0
    h = Math.imul(h, 16777619)
  }
  return Math.abs(h)
}

function pick<T>(list: readonly T[], seed: number): T {
  return list[seed % list.length]!
}

/* ---------- 本地六维模板（无 LLM 也能出结果） ---------- */

const JOB_WORDS = [
  '保安',
  '刑警',
  '法医',
  '警察',
  '教师',
  '老师',
  '律师',
  '医生',
  '护士',
  '学生',
  '老板',
  '记者',
  '主播',
  '服务员',
  '司机',
  '厨师',
  '快递员',
  '外卖员',
  '包工头',
  '老板娘',
  '工人',
  '工程师',
  '秘书',
  '管家',
  '老板'
] as const

const CN_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
}

/** 把「五十二」「二十」「十五」这类中文年龄换成数字；不认识返回 null。 */
function chineseNumber(text: string): number | null {
  if (!text) return null
  if (/^\d+$/.test(text)) return Number(text)
  let total = 0
  let section = 0
  let number = 0
  for (const ch of text) {
    if (ch === '十') {
      section += (number || 1) * 10
      number = 0
    } else if (ch === '百') {
      section += (number || 1) * 100
      number = 0
    } else {
      const digit = CN_DIGITS[ch]
      if (digit === undefined) return null
      number = digit
    }
  }
  total += section + number
  return total > 0 ? total : null
}

function ageNumber(raw: string): number | null {
  const arabic = /(\d{1,3})\s*(?:多)?\s*岁/.exec(raw)
  if (arabic) return Number(arabic[1])
  const chinese = /([零一二两三四五六七八九十百]{1,4})\s*(?:多)?\s*岁/.exec(raw)
  if (chinese) return chineseNumber(chinese[1]!)
  return null
}

function ageFeelOf(raw: string, importance: string): string {
  const n = ageNumber(raw)
  if (n !== null) {
    if (n <= 12) return '少年感'
    if (n <= 19) return '十七八岁'
    if (n <= 25) return '二十出头'
    if (n <= 35) return '三十出头'
    if (n <= 45) return '四十上下'
    if (n <= 55) return '五十上下'
    if (n <= 65) return '六十多'
    return '苍老'
  }
  if (/少年|少女|孩子|学生/.test(raw)) return '少年感'
  if (/老年|退休|花甲|白发/.test(raw)) return '六十多'
  return importance === 'lead' ? '三十出头' : '二十出头'
}

function genderOf(raw: string): '男' | '女' {
  if (/女性|女孩|女人|女/.test(raw)) return '女'
  if (/男性|男孩|男人|男/.test(raw)) return '男'
  return '男'
}

function jobOf(raw: string, importance: string, isNarrator: boolean): string {
  if (isNarrator) return '旁白'
  for (const word of JOB_WORDS) if (raw.includes(word)) return word
  return importance === 'lead' ? '主角' : importance === 'npc' ? '路人' : '配角'
}

function buildBrief(character: CharacterVoiceRow): VoiceBrief {
  const raw = `${character.appearance ?? ''} ${character.notes ?? ''}`.trim()
  const seed = hashOf(character.name)
  const gender = genderOf(raw)
  const ageFeel = ageFeelOf(raw, character.importance)
  const job = jobOf(raw, character.importance, character.isNarrator)
  const isLead = character.importance === 'lead'
  const isNpc = character.importance === 'npc'
  const isNarrator = character.isNarrator

  const pitch = character.isNarrator
    ? '中低'
    : gender === '男'
      ? isLead
        ? '中低'
        : '中高'
      : isLead
        ? '中高'
        : isNpc
          ? '中高'
          : '中低'

  const timbrePool = ['沙哑颗粒', '磁性', '圆润', '干净', '通透', '厚实']
  let timbre: string[] = [pick(timbrePool, seed + (isLead ? 0 : 3))]
  if (/固执|倔/.test(raw)) timbre = ['沙哑颗粒']
  else if (/冷静|冷/.test(raw)) timbre = ['干净']
  else if (/油滑|滑头/.test(raw)) timbre = ['油滑']
  else if (/温柔|温和/.test(raw)) timbre = ['圆润']
  else if (isLead) timbre = ['沙哑颗粒']

  const resonance = character.isNarrator
    ? '共鸣位置靠前'
    : gender === '男'
      ? '胸腔共鸣厚'
      : '头腔明亮'
  const breath = isLead ? '中气足' : isNpc ? '音量偏小' : '声量中等'
  const accent = character.isNarrator ? '普通话' : pick(['北方口音', '京腔', '东北口音', '川渝口音', '江浙口音', '无口音'], seed + 1)
  const articulation = isLead ? '咬字干脆' : isNpc ? '咬字松散' : '字正腔圆'
  const tail = isLead ? '尾音收得短' : '尾音平'
  const emotionPool = ['克制', '温和', '冷淡', '疲惫', '紧绷', '热络', '疏离']
  let emotionBase = isNarrator
    ? '冷静旁观略带悲悯'
    : isLead
      ? '克制'
      : isNpc
        ? '热络'
        : '温和'
  if (/急躁|暴躁/.test(raw)) emotionBase = '紧绷'
  else if (/疲惫|累/.test(raw)) emotionBase = '疲惫'
  else if (/温柔|温和/.test(raw)) emotionBase = '温和'
  else if (/冷静/.test(raw)) emotionBase = '冷淡'
  else if (!isNarrator && !isLead && !isNpc) emotionBase = pick(emotionPool, seed)
  const pace = character.isNarrator ? '中等偏慢、句末留白' : isLead ? '偏慢' : isNpc ? '中等' : '偏快'
  const energy = isLead ? '能量足' : isNpc ? '压着说话' : '能量中等'
  const scene = character.isNarrator ? '旁白解说' : /校园|学生/.test(raw) ? '校园戏' : /家庭|父亲|母亲|孩子/.test(raw) ? '家庭戏' : '短剧现场对白'
  const anchor = isLead ? timbre[0]! : ''

  return {
    persona: `${ageFeel}的${gender}人，${job}`,
    ageFeel,
    gender,
    pitch,
    timbre,
    resonance,
    breath,
    articulation,
    accent,
    tail,
    emotionBase,
    pace,
    energy,
    scene,
    anchor
  }
}

const PROMPT_FILLERS = ['气息稳', '句间停半拍', '共鸣位置稳', '音量中等', '句子连得紧', '尾音不上挑'] as const

/** 六槽位拼接，落在 80–120 字（硬上限 150，超了按权重删形容词）。 */
export function promptFromBrief(brief: VoiceBrief): string {
  const core = [
    brief.persona,
    `${brief.pitch}音`,
    brief.timbre.join('、'),
    brief.resonance,
    brief.breath,
    `${brief.articulation}、${brief.tail}`,
    brief.accent,
    brief.emotionBase,
    `语速${brief.pace}`,
    brief.energy,
    `用于${brief.scene}`,
    '不要播音腔',
    '不要戏剧化表演'
  ]
  // 禁忌固定收尾，补语插在它们前面
  const negatives = core.splice(core.length - 2, 2)
  const fillers: string[] = []
  const render = (): string => `${[...core, ...fillers, ...negatives].join('，')}。`
  let i = 0
  while (charCount(render()) < 80 && i < PROMPT_FILLERS.length) fillers.push(PROMPT_FILLERS[i++]!)
  // 超 120 字：先删补语，再按权重删能量、共鸣
  while (charCount(render()) > 120 && fillers.length > 0) fillers.pop()
  if (charCount(render()) > 120) {
    const idx = core.indexOf(brief.energy)
    if (idx >= 0) core.splice(idx, 1)
  }
  if (charCount(render()) > 120) {
    const idx = core.indexOf(brief.resonance)
    if (idx >= 0) core.splice(idx, 1)
  }
  return render()
}

const PLACES = ['城南', '西关', '老北站', '清河', '南巷', '河东', '北关', '纺织城'] as const
const WORKPLACES = ['城南分局', '西关菜市场', '第三纺织厂', '街道办', '县医院', '老汽车站', '城南小学', '机床厂'] as const
const NICKNAMES_MALE = ['老张', '小李', '王师傅', '老周', '强子', '老马', '小陈', '老赵'] as const
const NICKNAMES_FEMALE = ['刘姐', '王姐', '小芳', '李婶', '周姐', '阿珍', '陈姐', '张姨'] as const
const CLOSERS = ['你说，这日子到底图个啥？', '你说，这事儿能怪我吗？', '你说，人这一辈子图个啥？', '你说，换了你该怎么办？'] as const

/** 试听文本：第一人称自述 + 1 个数字 + 1 个专有名词 + 问句收尾，46–56 字。 */
export function previewFromBrief(character: CharacterVoiceRow, brief: VoiceBrief): string {
  const seed = hashOf(character.name)
  const place = pick(PLACES, seed)
  const workplace = pick(WORKPLACES, seed + 1)
  const nickname = pick(brief.gender === '女' ? NICKNAMES_FEMALE : NICKNAMES_MALE, seed + 2)
  const years = 3 + (seed % 15)
  const prefix = `我叫${character.name}，${brief.ageFeel}，${place}人。`
  const optional = [`在${workplace}干了${years}年，`, `街坊都喊我${nickname}，`, `这些年见的事儿不少，`]
  const closer = pick(CLOSERS, seed + 3)
  const text = (extras: string[]): string => `${prefix}${extras.join('')}${closer}`
  // 在 [46, 56] 字窗口内取最长的一档；全超上限就退到窗口内最短；仍不足则补一句垫字后收口
  let fallback = ''
  for (let n = optional.length; n >= 0; n--) {
    const candidate = text(optional.slice(0, n))
    const len = charCount(candidate)
    if (len <= 56) {
      if (len >= 46) return candidate
      fallback = candidate
      break
    }
  }
  const padded = fallback.replace(closer, `这两年过得不容易，${closer}`)
  if (charCount(padded) <= 56) return padded
  return fallback
}

function estimateSec(previewText: string): number {
  return Math.round((charCount(previewText) / 4.2) * 10) / 10
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function createVoiceDesignService(deps: VoiceDesignDeps): VoiceDesignService {
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? defaultSleep
  const gap = deps.minIntervalMs ?? RATE_LIMIT_GAP_MS
  const keepDays = deps.keepDays ?? DEFAULT_KEEP_DAYS
  let lastRequestAt = 0

  async function waitForSlot(): Promise<void> {
    if (gap <= 0) return
    if (lastRequestAt > 0) {
      const wait = gap - (now() - lastRequestAt)
      if (wait > 0) await sleep(wait)
    }
    lastRequestAt = now()
  }

  function projectIdOf(db: DatabaseSync): string {
    const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
    if (!project) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return project.id
  }

  function candidatesDir(projectPath: string): string {
    return join(projectPath, '资产', '音色', '候选')
  }

  function absoluteTrialPath(projectPath: string, rel: string | null): string | null {
    if (!rel) return null
    return isAbsolute(rel) ? rel : join(projectPath, rel)
  }

  function candidateRow(db: DatabaseSync, candidateId: string): Record<string, unknown> | undefined {
    return db
      .prepare('SELECT * FROM voice_design_candidate WHERE id = ? AND project_id = (SELECT id FROM project LIMIT 1)')
      .get(candidateId) as Record<string, unknown> | undefined
  }

  return {
    propose({ projectPath, characterId }) {
      const db = dbOf(deps.getDb(projectPath))
      const character = characterOf(db, characterId)
      const brief = buildBrief(character)
      const templatePrompt = promptFromBrief(brief)
      const templatePreview = previewFromBrief(character, brief)
      const storedPrompt = (character.voicePrompt ?? '').trim()
      const storedPreview = (character.voicePreview ?? '').trim()
      const prompt = storedPrompt || templatePrompt
      const previewText = storedPreview || templatePreview
      const source: VoiceDesignProposal['source'] =
        storedPrompt && storedPreview ? 'stored' : storedPrompt || storedPreview ? 'mixed' : 'template'
      return {
        characterId: character.name,
        prompt,
        previewText,
        estimatedSec: estimateSec(previewText),
        brief,
        source
      }
    },

    async design({ projectPath, characterId, prompt, previewText, count, episodeId }) {
      const db = dbOf(deps.getDb(projectPath))
      const character = characterOf(db, characterId)
      const text = String(prompt ?? '').trim()
      const preview = String(previewText ?? '').trim()
      if (text.length < 20 || text.length > 300) {
        throw appError('validate', 'VALIDATION', '音色描述需在 20–300 字之间')
      }
      if (!preview) throw appError('validate', 'VALIDATION', '试听文本不能为空')
      if (charCount(preview) > 500) throw appError('validate', 'VALIDATION', '试听文本不能超过 500 字')
      const total = Math.max(1, Math.min(MAX_COUNT, Math.trunc(count ?? DEFAULT_COUNT)))
      const projectId = projectIdOf(db)
      const dir = candidatesDir(projectPath)
      mkdirSync(dir, { recursive: true })
      const client = deps.getAudio()
      const created: VoiceDesignCandidate[] = []
      try {
        for (let i = 0; i < total; i++) {
          await waitForSlot()
          const { voiceId, audio } = await client.designVoice({ prompt: text, previewText: preview })
          const id = randomUUID()
          const ext = audioExtOf(audio)
          const fileName = `${safeFilePart(character.name)}-${id}.${ext}`
          const rel = join('资产', '音色', '候选', fileName)
          writeFileSync(join(projectPath, rel), audio)
          const createdAt = new Date(now()).toISOString()
          db.prepare(
            'INSERT INTO voice_design_candidate (id, project_id, character_id, prompt, preview_text, voice_id, trial_path, duration_s, status, activated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?)'
          ).run(id, projectId, character.name, text, preview, voiceId, rel, 'candidate', createdAt)
          created.push({
            id,
            projectId,
            characterId: character.name,
            prompt: text,
            previewText: preview,
            voiceId,
            trialPath: rel,
            durationSec: null,
            status: 'candidate',
            activatedAt: null,
            createdAt
          })
        }
      } finally {
        if (created.length) commitAll(projectPath, `[⑩音色] 生成 ${character.name} 参考音（${created.length} 候选）`)
      }
      // 用量台账：音色设计按次记（只记成功生成的候选数），归属当前集
      if (created.length > 0) {
        deps.onUsage?.({
          projectPath,
          characterId: character.name,
          count: created.length,
          episodeId: episodeId ?? null
        })
      }
      return created
    },

    adopt({ projectPath, candidateId, durationSec }) {
      const db = dbOf(deps.getDb(projectPath))
      const row = candidateRow(db, candidateId)
      if (!row) throw appError('validate', 'NOT_FOUND', '候选不存在或已被清理')
      const candidate = candidateOf(row)
      if (candidate.status !== 'candidate') {
        throw appError('validate', 'VALIDATION', `候选状态为 ${candidate.status}，不能再采用`)
      }
      // 时长红线只有一条：>2s 且 ≤15s（8–14s 都是好样本，10s 只是推荐值）
      if (!(durationSec > 2 && durationSec <= 15)) {
        throw appError('validate', 'VALIDATION', `参考音时长需在 2–15s（当前 ${durationSec}s）`)
      }
      const abs = absoluteTrialPath(projectPath, candidate.trialPath)
      if (!abs || !existsSync(abs)) throw appError('validate', 'NOT_FOUND', '候选音频文件不存在，请重新生成')

      // 1) 入库（voice.add 负责落盘 + git commit）；本服务绝不调合成
      const added = deps.voice.add({
        projectPath,
        character: candidate.characterId,
        sourcePath: abs,
        durationSec,
        notes: '音色设计参考音'
      })
      // 2) 记录音色来源：voice_id 只登记，不激活、不合成
      db.prepare(
        'UPDATE voice_profile SET provider = ?, voice_id = ?, design_prompt = ?, preview_text = ? WHERE id = ?'
      ).run(PROVIDER_ID, candidate.voiceId, candidate.prompt, candidate.previewText, added.id)
      // 3) 候选状态机：本次 adopted，同角色其余 candidate 作废
      db.prepare("UPDATE voice_design_candidate SET status = 'adopted', duration_s = ? WHERE id = ?").run(
        durationSec,
        candidate.id
      )
      db.prepare(
        "UPDATE voice_design_candidate SET status = 'discarded' WHERE character_id = ? AND id <> ? AND status = 'candidate'"
      ).run(candidate.characterId, candidate.id)
      commitAll(projectPath, `[⑩音色] 采用 ${candidate.characterId} 参考音 ${durationSec}s`)
      return {
        sampleId: added.id,
        voiceId: candidate.voiceId,
        characterId: candidate.characterId,
        trialPath: candidate.trialPath,
        durationSec,
        profile: {
          provider: PROVIDER_ID,
          voiceId: candidate.voiceId,
          designPrompt: candidate.prompt,
          previewText: candidate.previewText
        }
      }
    },

    discard({ projectPath, candidateId }) {
      const db = dbOf(deps.getDb(projectPath))
      const row = candidateRow(db, candidateId)
      if (!row) return { discarded: false }
      const candidate = candidateOf(row)
      if (candidate.status === 'adopted') {
        throw appError('validate', 'VALIDATION', '已采用的候选不能丢弃')
      }
      db.prepare("UPDATE voice_design_candidate SET status = 'discarded' WHERE id = ?").run(candidate.id)
      const abs = absoluteTrialPath(projectPath, candidate.trialPath)
      if (abs && existsSync(abs)) {
        try {
          unlinkSync(abs)
        } catch {
          /* 文件被占用时保留，状态已作废 */
        }
      }
      commitAll(projectPath, `[⑩音色] 丢弃 ${candidate.characterId} 候选`)
      return { discarded: true }
    },

    list({ projectPath, characterId }) {
      const db = dbOf(deps.getDb(projectPath))
      const rows = characterId
        ? (db
            .prepare(
              'SELECT * FROM voice_design_candidate WHERE project_id = (SELECT id FROM project LIMIT 1) AND character_id = ? ORDER BY created_at DESC'
            )
            .all(characterId) as Record<string, unknown>[])
        : (db
            .prepare(
              'SELECT * FROM voice_design_candidate WHERE project_id = (SELECT id FROM project LIMIT 1) ORDER BY created_at DESC'
            )
            .all() as Record<string, unknown>[])
      return rows.map(candidateOf)
    },

    prune({ projectPath }) {
      const db = dbOf(deps.getDb(projectPath))
      const cutoff = new Date(now() - keepDays * 24 * 60 * 60 * 1000).toISOString()
      // 只清理非 adopted 的候选：已采用的参考音是正式资产，永不删
      const rows = db
        .prepare(
          "SELECT * FROM voice_design_candidate WHERE project_id = (SELECT id FROM project LIMIT 1) AND status <> 'adopted' AND (status = 'expired' OR created_at < ?)"
        )
        .all(cutoff) as Record<string, unknown>[]
      let removed = 0
      for (const row of rows) {
        const candidate = candidateOf(row)
        db.prepare('DELETE FROM voice_design_candidate WHERE id = ?').run(candidate.id)
        const abs = absoluteTrialPath(projectPath, candidate.trialPath)
        if (abs && existsSync(abs)) {
          try {
            unlinkSync(abs)
            removed++
          } catch {
            /* 文件删不掉时行已删，下次不会重复计数 */
            removed++
          }
        } else {
          removed++
        }
      }
      if (removed > 0) commitAll(projectPath, `[⑩音色] 清理过期候选 ${removed} 个`)
      return { removed }
    }
  }
}
