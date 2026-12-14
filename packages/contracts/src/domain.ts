import { z } from 'zod'
import { ScriptPhaseSchema } from './phase'

/* ---------- 通用 ---------- */

export const CostSchema = z.object({
  amount: z.number(),
  unit: z.enum(['credit', 'usd', 'cny']),
  raw: z.string().optional()
})
export type CostInfo = z.infer<typeof CostSchema>

export const SegmentStatusSchema = z.enum([
  'pending',
  'queued',
  'running',
  'awaiting_review',
  'approved',
  'redo',
  'skipped'
])
export type SegmentStatus = z.infer<typeof SegmentStatusSchema>


/* ---------- 密钥（ADR：DPAPI 密文） ---------- */

export const ProviderIdSchema = z.enum(['openai', 'agnes', 'jimeng', 'seedance', 'runninghub', 'minimax'])
export type ProviderId = z.infer<typeof ProviderIdSchema>

export const SecretInfoSchema = z.object({
  provider: ProviderIdSchema,
  tail4: z.string(),
  updatedAt: z.string()
})
export type SecretInfo = z.infer<typeof SecretInfoSchema>

export const KeyTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative().optional(),
  message: z.string()
})
export type KeyTestResult = z.infer<typeof KeyTestResultSchema>

/* ---------- 项目 ---------- */

export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  aspect: z.string().default('16:9'),
  fps: z.number().int().positive().default(24),
  createdAt: z.string()
})
export type Project = z.infer<typeof ProjectSchema>

export const RecentProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  lastOpenedAt: z.string(),
  missing: z.boolean().default(false)
})
export type RecentProject = z.infer<typeof RecentProjectSchema>

/* ---------- 集（一部剧多集） ---------- */

/**
 * 集状态。第一阶段只落数据：pending（空集）/ scripted（已有剧本）/
 * storyboarded（已有分镜）/ done（已交付）；服务层按字符串存，后续可扩展。
 */
export const EpisodeStatusSchema = z.enum(['pending', 'scripted', 'storyboarded', 'done'])
export type EpisodeStatus = z.infer<typeof EpisodeStatusSchema>

export const EpisodeSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  no: z.number().int().positive(),
  title: z.string(),
  status: EpisodeStatusSchema,
  /** 原始剧本来源路径（导入时记录；占位集为 null） */
  sourcePath: z.string().nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string()
})
export type Episode = z.infer<typeof EpisodeSchema>

/** 导入拆分预览：每集一行，供 UI 确认。 */
export const EpisodeSplitPreviewSchema = z.object({
  no: z.number().int().positive(),
  title: z.string(),
  chars: z.number().int().nonnegative()
})
export type EpisodeSplitPreview = z.infer<typeof EpisodeSplitPreviewSchema>

/**
 * 导入确认落库：一条 = 一集的集号、标题与正文。
 * 前端确认预览后把每集正文原样送回，服务层按集号幂等写入（重复确认只更新不新增）。
 */
export const EpisodeImportItemSchema = z.object({
  no: z.number().int().positive(),
  title: z.string(),
  text: z.string().min(1)
})
export type EpisodeImportItem = z.infer<typeof EpisodeImportItemSchema>

/** 导入确认结果：每集落库后的 id / 集号 / 标题 / 正文字数。 */
export const EpisodeImportRowSchema = z.object({
  id: z.string(),
  no: z.number().int().positive(),
  title: z.string(),
  chars: z.number().int().nonnegative()
})
export type EpisodeImportRow = z.infer<typeof EpisodeImportRowSchema>

export const EpisodeImportResultSchema = z.object({
  episodes: z.array(EpisodeImportRowSchema)
})
export type EpisodeImportResult = z.infer<typeof EpisodeImportResultSchema>

/* ---------- 剧本 ---------- */

export const ScriptDocSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  srcPath: z.string(),
  kind: z.enum(['prose', 'shotlist', 'mixed']),
  structured: z.unknown()
})
export type ScriptDoc = z.infer<typeof ScriptDocSchema>


/* ---------- 剧本结构（TICKET-008） ---------- */

export const SceneSchema = z.object({
  index: z.number().int().positive(),
  title: z.string(),
  text: z.string()
})
export type Scene = z.infer<typeof SceneSchema>

/**
 * 故事设定（项目级）：剧本抽取时推断，角色外形与生图提示词都引用它。
 * 全部字段 optional，旧项目/旧抽取结果没有这一段也能正常解析。
 */
export const StorySettingSchema = z.object({
  era: z.string().optional(),
  country: z.string().optional(),
  region: z.string().optional(),
  note: z.string().optional()
})
export type StorySetting = z.infer<typeof StorySettingSchema>

export const ScriptCharacterSchema = z.object({
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  appearance: z.string().optional(),
  voice: z.string().optional(),
  /** 六维音色提示词（给音色设计模型），有对白的角色与旁白才会生成 */
  voicePrompt: z.string().optional(),
  /** 参考音试听文本（第一人称自我介绍，42–50 字 ≈ 10s） */
  voicePreview: z.string().optional(),
  notes: z.string().optional(),
  /** 剧本里确有变化的阶段（换装/受伤/变强…）；旧抽取结果没有该字段 */
  phases: z.array(ScriptPhaseSchema).optional()
})
export type ScriptCharacter = z.infer<typeof ScriptCharacterSchema>

export const ScriptSceneSchema = z.object({
  name: z.string(),
  era: z.string().optional(),
  light: z.string().optional(),
  mood: z.string().optional(),
  /** 场景基准生图提示词（中文，只写环境，不出现人物）。旧数据没有该字段。 */
  prompt: z.string().optional(),
  /** 该场景在剧本里出现的时段：'day' / 'night'，可同时出现。旧数据缺省按 ['day']。 */
  timeOfDay: z.array(z.string()).optional(),
  /** 剧本里确有变化的阶段（被毁/翻新/改造…）；旧抽取结果没有该字段 */
  phases: z.array(ScriptPhaseSchema).optional()
})
export type ScriptScene = z.infer<typeof ScriptSceneSchema>

/** 剧本里可提取的物品（道具）：提示词描述外观、材质、年代，供资产页一键生图。 */
export const ScriptPropSchema = z.object({
  name: z.string(),
  prompt: z.string().optional(),
  /** 该道具主要出现的场景名，无法判断时省略。 */
  scene: z.string().optional()
})
export type ScriptProp = z.infer<typeof ScriptPropSchema>

/* ---------- 场景/道具命名与昼夜判定 ---------- */

/** 夜图变体后缀：基准图 `场景名`，夜图 `场景名·夜`。 */
export const NIGHT_SCENE_SUFFIX = '·夜'

/** `场景名` → `场景名·夜`（传入带后缀的名字时先去掉再拼，保持幂等）。 */
export function nightSceneName(name: string): string {
  return `${sceneBaseName(name)}${NIGHT_SCENE_SUFFIX}`
}

/** 名字是否已经是夜图变体。 */
export function isNightSceneName(name: string): boolean {
  return name.trim().endsWith(NIGHT_SCENE_SUFFIX)
}

/** `场景名·夜` → `场景名`；普通名字原样返回。 */
export function sceneBaseName(name: string): string {
  const trimmed = name.trim()
  return trimmed.endsWith(NIGHT_SCENE_SUFFIX) ? trimmed.slice(0, -NIGHT_SCENE_SUFFIX.length) : trimmed
}

const NIGHT_WORDS = new Set(['night', '夜晚', '晚上', '深夜', '夜里', '夜幕', '入夜'])

/** 单个时段值是否表示夜晚（兼容 LLM 返回中文）。 */
export function isNightTimeValue(value: string): boolean {
  return NIGHT_WORDS.has(value.trim().toLowerCase())
}

/** 场景时段，缺省 ['day']（兼容没有 timeOfDay 的旧抽取结果）。 */
export function sceneTimeOfDay(scene: { timeOfDay?: string[] }): string[] {
  const list = (scene.timeOfDay ?? []).map((value) => value.trim().toLowerCase()).filter(Boolean)
  return list.length > 0 ? list : ['day']
}

/** 该场景是否需要夜图变体。 */
export function sceneNeedsNight(scene: { timeOfDay?: string[] }): boolean {
  return sceneTimeOfDay(scene).some((value) => NIGHT_WORDS.has(value))
}

/** 该场景是否只有夜晚时段（用于判断整场戏都是夜景）。 */
export function sceneIsNightOnly(scene: { timeOfDay?: string[] }): boolean {
  const list = sceneTimeOfDay(scene)
  return list.length > 0 && list.every((value) => NIGHT_WORDS.has(value))
}

/** 夜图必须继承基准图构图：提示词强制带上这句约束（幂等）。 */
export const NIGHT_SCENE_PROMPT_CONSTRAINT = '与参考图完全相同的构图、机位、物体位置，只把时间改为夜晚'

export function buildNightScenePrompt(basePrompt: string): string {
  const text = basePrompt.trim()
  if (!text) return NIGHT_SCENE_PROMPT_CONSTRAINT
  if (text.includes(NIGHT_SCENE_PROMPT_CONSTRAINT)) return text
  return `${text}；${NIGHT_SCENE_PROMPT_CONSTRAINT}（夜间灯光，建筑与陈设位置不变）`
}

/** 分镜阶段无法从剧本/相邻镜头确认场景时的占位值：生成门禁会把它当缺失场景拒绝。 */
export const PENDING_SCENE = '待确认场景'

export function isPendingScene(name: string | null | undefined): boolean {
  return (name ?? '').trim() === PENDING_SCENE
}

/**
 * 台词三分类：
 * - dialogue 对白：画面角色开口，口型匹配，用该角色自己的 10s 音色；
 * - vo 介绍旁白：局外旁白，画面里所有人物都不开口，用全篇统一的旁白音色；
 * - inner 心声：画面中某角色的内心活动，该角色不开口，用该角色本人的 10s 音色；
 * - action 动作描写：不是台词，不出声（保留旧值）。
 */
export const ScriptDialogueKindSchema = z.enum(['dialogue', 'vo', 'inner', 'action'])
export type ScriptDialogueKind = z.infer<typeof ScriptDialogueKindSchema>

export const ScriptDialogueSchema = z.object({
  id: z.string(),
  sceneIndex: z.number().int().nonnegative(),
  speaker: z.string(),
  text: z.string(),
  kind: ScriptDialogueKindSchema.default('dialogue')
})
export type ScriptDialogue = z.infer<typeof ScriptDialogueSchema>

export const ScriptPaceModeSchema = z.enum(['drama', 'infoflow'])
export type ScriptPaceMode = z.infer<typeof ScriptPaceModeSchema>

export const SCRIPT_PACE_MODE_LABELS: Record<ScriptPaceMode, string> = {
  drama: '短剧模式',
  infoflow: '信息流模式'
}

/**
 * 短剧单集目标时长档位：
 * - 60s：60 秒一集（高密度爽剧/强钩子快节奏）
 * - 120_180s：2–3 分钟一集（标准短剧单集）
 * - unlimited：不限时长（按剧情精炼提纯，不硬压总时长，但同样去废戏与冗余内心戏）
 */
export const EpisodeDurationPresetSchema = z.enum(['60s', '120_180s', 'unlimited'])
export type EpisodeDurationPreset = z.infer<typeof EpisodeDurationPresetSchema>

export const DEFAULT_EPISODE_DURATION_PRESET: EpisodeDurationPreset = '120_180s'

export const EPISODE_DURATION_PRESET_LABELS: Record<EpisodeDurationPreset, string> = {
  '60s': '60秒一集',
  '120_180s': '2–3分钟一集',
  unlimited: '不限时长'
}

export interface EpisodeDurationSpec {
  label: string
  /** 理想目标区间下限（秒）；unlimited 为 null */
  minSec: number | null
  /** 理想目标区间上限（秒）；unlimited 为 null */
  maxSec: number | null
  /** 超过该秒数触发后端自动 AI 压缩精修；unlimited 为 null */
  compressTriggerSec: number | null
  /** 校验器报超时告警的阈值（秒）；unlimited 为 null */
  warnOverSec: number | null
  /** 单集剧本原文字数超过此阈值时，提示用户可用「AI 精炼分集」；unlimited 为 null */
  suggestSplitChars: number | null
  /** 预计 15s 分段数提示 */
  segmentRangeHint: string
  /** 抽取阶段建议精炼后的单集台词总字数参考 */
  dialogueCharHint: string
}

export const EPISODE_DURATION_PRESET_SPECS: Record<EpisodeDurationPreset, EpisodeDurationSpec> = {
  '60s': {
    label: '60秒一集',
    minSec: 50,
    maxSec: 65,
    compressTriggerSec: 72,
    warnOverSec: 75,
    suggestSplitChars: 1200,
    segmentRangeHint: '4–5 段（每段 ≤14s）',
    dialogueCharHint: '约 180–260 字高密度金句'
  },
  '120_180s': {
    label: '2–3分钟一集',
    minSec: 120,
    maxSec: 180,
    compressTriggerSec: 195,
    warnOverSec: 195,
    suggestSplitChars: 2600,
    segmentRangeHint: '9–13 段（每段 ≤14s）',
    dialogueCharHint: '约 450–700 字精炼对白'
  },
  unlimited: {
    label: '不限时长',
    minSec: null,
    maxSec: null,
    compressTriggerSec: null,
    warnOverSec: null,
    suggestSplitChars: null,
    segmentRangeHint: '按精炼剧情自然分段',
    dialogueCharHint: '不硬限总字数，但必须删净水话与非核心内心戏'
  }
}

export function episodeDurationPresetOrDefault(value: unknown): EpisodeDurationPreset {
  const parsed = EpisodeDurationPresetSchema.safeParse(value)
  return parsed.success ? parsed.data : DEFAULT_EPISODE_DURATION_PRESET
}

export const ScriptExtractionSchema = z.object({
  docType: z.enum(['prose', 'shotlist', 'mixed']),
  /** 拆解节奏模式：短剧模式 / 信息流模式；旧数据没有该字段时默认为 drama。 */
  paceMode: ScriptPaceModeSchema.optional(),
  /** 短剧单集目标时长档位：60s / 120_180s / unlimited；旧数据没有该字段时默认按 120_180s。 */
  durationPreset: EpisodeDurationPresetSchema.optional(),
  /** 故事设定：年代 / 国家 / 地域 / 题材。旧数据没有该字段时为 undefined。 */
  setting: StorySettingSchema.optional(),
  characters: z.array(ScriptCharacterSchema).default([]),
  scenes: z.array(ScriptSceneSchema).default([]),
  /** 剧本里出现的可提取物品（道具）；旧抽取结果没有该字段时为 undefined。 */
  props: z.array(ScriptPropSchema).optional(),
  dialogue: z.array(ScriptDialogueSchema).default([]),
  suggestions: z.array(z.string()).default([])
})
export type ScriptExtraction = z.infer<typeof ScriptExtractionSchema>

export const ScriptStructuredSchema = z.object({
  raw: z.string(),
  scenes: z.array(SceneSchema),
  stats: z.object({ chars: z.number().int().nonnegative(), scenes: z.number().int().nonnegative() }),
  extraction: ScriptExtractionSchema.optional()
})
export type ScriptStructured = z.infer<typeof ScriptStructuredSchema>

/* ---------- 分镜 ---------- */

export const ShotSchema = z.object({
  id: z.string(),
  segmentId: z.string(),
  no: z.number().int().positive(),
  durSec: z.number().positive(),
  size: z.string().optional(),
  camera: z.string().optional(),
  visual: z.string(),
  line: z.string().optional(),
  speaker: z.string().optional(),
  sound: z.string().optional()
})
export type Shot = z.infer<typeof ShotSchema>

export const SegmentSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  no: z.number().int().positive(),
  durationSec: z.number().positive(),
  scene: z.string().optional(),
  cast: z.array(z.string()).default([]),
  status: SegmentStatusSchema.default('pending'),
  currentVersion: z.number().int().nonnegative().default(0)
})
export type Segment = z.infer<typeof SegmentSchema>


/* ---------- 分镜草稿（TICKET-014） ---------- */

export const ShotDraftSchema = z.object({
  sceneIndex: z.number().int().nonnegative(),
  size: z.string().optional(),
  camera: z.string().optional(),
  visual: z.string(),
  line: z.string().optional(),
  speaker: z.string().optional(),
  /** 台词的分类；旧分镜没有该字段，按说话人与文本兜底判断。 */
  kind: ScriptDialogueKindSchema.optional(),
  sound: z.string().optional(),
  durSec: z.number().positive().max(20)
})
export type ShotDraft = z.infer<typeof ShotDraftSchema>

export const StoryboardDraftSchema = z.object({
  shots: z.array(ShotDraftSchema).min(1),
  notes: z.array(z.string()).default([])
})
export type StoryboardDraft = z.infer<typeof StoryboardDraftSchema>

/* ---------- 提示词 ---------- */

export const PromptRevSchema = z.object({
  id: z.string(),
  segmentId: z.string(),
  rev: z.number().int().positive(),
  text: z.string(),
  skillId: z.string(),
  styleId: z.string(),
  styleVersion: z.string().optional(),
  diffFromPrev: z.string().optional(),
  createdBy: z.enum(['agent', 'user'])
})
export type PromptRev = z.infer<typeof PromptRevSchema>

/* ---------- 资产 ---------- */

/** 资产图片条目：旧项目可能是纯路径字符串，新项目带 sha/bytes，阶段图带 phaseId。 */
export const AssetImageEntrySchema = z
  .object({
    path: z.string().min(1),
    sha256: z.string().optional(),
    bytes: z.number().int().nonnegative().optional(),
    /** 该图属于哪个阶段（角色/场景阶段树）；普通资产图没有该字段 */
    phaseId: z.string().optional()
  })
  .passthrough()
export type AssetImageEntry = z.infer<typeof AssetImageEntrySchema>

export const AssetSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  kind: z.enum(['character', 'scene', 'prop', 'crowd']),
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  images: z.array(z.union([z.string(), AssetImageEntrySchema])).default([]),
  features: z.record(z.string(), z.unknown()).default({}),
  status: z.enum(['missing', 'draft', 'confirmed']).default('missing')
})
export type Asset = z.infer<typeof AssetSchema>

/* ---------- 音色 / 配音（ADR-010） ---------- */

export const VoiceProfileSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  characterId: z.string(),
  isLead: z.boolean().default(false),
  provider: z.string(),
  voiceId: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
  baseline: z.record(z.string(), z.unknown()).default({}),
  license: z.record(z.string(), z.unknown()).default({})
})
export type VoiceProfile = z.infer<typeof VoiceProfileSchema>

export const DialogueLineSchema = z.object({
  id: z.string(),
  shotId: z.string(),
  speaker: z.string(),
  text: z.string(),
  kind: z.enum(['on_camera', 'vo']),
  emotion: z.string().optional(),
  rate: z.number().positive().default(1),
  targetSec: z.number().positive(),
  charBudget: z.number().int().positive()
})
export type DialogueLine = z.infer<typeof DialogueLineSchema>

export const DubTakeSchema = z.object({
  id: z.string(),
  lineId: z.string(),
  version: z.number().int().positive(),
  audioPath: z.string(),
  durationSec: z.number().positive(),
  provider: z.string(),
  cost: CostSchema.optional(),
  gateResult: z.record(z.string(), z.unknown()).optional(),
  approved: z.boolean().default(false)
})
export type DubTake = z.infer<typeof DubTakeSchema>

export const LipsyncJobSchema = z.object({
  id: z.string(),
  shotId: z.string(),
  mode: z.enum(['C', 'B']),
  videoPath: z.string().optional(),
  audioPath: z.string(),
  method: z.string(),
  outputPath: z.string().optional(),
  qcScore: z.number().min(0).max(1).optional()
})
export type LipsyncJob = z.infer<typeof LipsyncJobSchema>

export const AudioTrackSchema = z.object({
  id: z.string(),
  segmentId: z.string(),
  kind: z.enum(['dialogue', 'vo', 'sfx', 'amb']),
  path: z.string()
})
export type AudioTrack = z.infer<typeof AudioTrackSchema>

/* ---------- 工作流档案（ADR-008 / ADR-009） ---------- */

export const SlotPolicySchema = z.enum([
  'derive',
  'pad-placeholder',
  'pad-duplicate',
  'canvas-bypass',
  'manual-variants'
])
export type SlotPolicy = z.infer<typeof SlotPolicySchema>

export const NodeSlotSchema = z.object({
  nodeId: z.string(),
  field: z.string()
})
export type NodeSlot = z.infer<typeof NodeSlotSchema>

export const DerivedVariantSchema = z.object({
  slots: z.number().int().positive(),
  providerWorkflowId: z.string(),
  createdAt: z.string(),
  stale: z.boolean().default(false)
})
export type DerivedVariant = z.infer<typeof DerivedVariantSchema>

export const WorkflowCapabilitySchema = z.object({
  maxImages: z.number().int().nonnegative(),
  /** 参考音频上限：条数与合计秒数都按该模型的硬上限落库，允许用户在档案里改。 */
  maxAudioClips: z.number().int().nonnegative().default(3),
  maxAudioSeconds: z.number().nonnegative().default(15),
  supportedSizes: z.array(z.string()).default([]),
  promptStyle: z.string().optional(),
  audioSlots: z.array(NodeSlotSchema).default([]),
  imageSlots: z.number().int().nonnegative().default(0),
  textSlots: z.number().int().nonnegative().default(0),
  audioRefMax: z.number().int().nonnegative().default(0),
  lengthRule: z.string().optional(),
  notes: z.string().optional()
})
export type WorkflowCapability = z.infer<typeof WorkflowCapabilitySchema>

/** 模型能力上限（可被 workflow_profile.capability 里的用户配置覆盖）。 */
export interface ModelCapabilityLimits {
  maxImages: number
  maxAudioClips: number
  maxAudioSeconds: number
}

export const DEFAULT_MODEL_CAPABILITY: ModelCapabilityLimits = {
  maxImages: 9,
  maxAudioClips: 3,
  maxAudioSeconds: 15
}

/** 按工作流/模型名识别的内置能力表；未识别的模型回落到 9 / 3 / 15。 */
export const MODEL_CAPABILITY_PRESETS: Record<string, ModelCapabilityLimits> = {
  'minimax-h3': { maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 15 },
  'minimax-h3-infoflow': { maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 15 },
  'seedance-2.0': { maxImages: 9, maxAudioClips: 3, maxAudioSeconds: 15 },
  'seedance-2.5': { maxImages: 30, maxAudioClips: 10, maxAudioSeconds: 30 },
  'wan3.0': { maxImages: 10, maxAudioClips: 5, maxAudioSeconds: 15 }
}

export interface CapabilityHint {
  name?: string | null
  workflowId?: string | null
  model?: string | null
  /** 工作流 JSON 里也可能带模型名，作为最后的识别线索。 */
  graphJson?: string | null
}

/**
 * 按档案名 / workflowId / 模型名 / 工作流 JSON 识别模型。
 * seedance-2.5 必须先于 seedance-2.0 匹配，否则 2.5 会被当成 2.0。
 */
export function detectModelCapabilityKey(hint: CapabilityHint): keyof typeof MODEL_CAPABILITY_PRESETS | null {
  const text = [hint.name, hint.workflowId, hint.model, hint.graphJson]
    .filter((value): value is string => Boolean(value && String(value).trim()))
    .join(' ')
    .toLowerCase()
  if (!text) return null
  if (/seedance[\s._-]*2[\s._-]*5/.test(text)) return 'seedance-2.5'
  if (/seedance[\s._-]*2[\s._-]*0/.test(text)) return 'seedance-2.0'
  if (/wan[\s._-]*3(?:[\s._-]*0)?(?:[^0-9]|$)/.test(text)) return 'wan3.0'
  if (/minimax[\s._-]*h3/.test(text) || /(?:^|[^a-z0-9])h3(?:[^a-z0-9]|$)/.test(text)) return 'minimax-h3'
  return null
}

export function detectModelCapability(hint: CapabilityHint): ModelCapabilityLimits {
  const key = detectModelCapabilityKey(hint)
  return key ? MODEL_CAPABILITY_PRESETS[key]! : DEFAULT_MODEL_CAPABILITY
}

function positiveOr(raw: unknown, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

/**
 * 合并「档案里已保存的配置」与「按模型名识别的默认值」：
 * 已配置的数字优先（UI 可改），缺失字段用模型默认值补，最终未知模型走 9 / 3 / 15。
 */
export function normalizeModelCapability(raw: unknown, hint: CapabilityHint = {}): ModelCapabilityLimits {
  const preset = detectModelCapability(hint)
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    maxImages: Math.floor(positiveOr(source['maxImages'], preset.maxImages)),
    maxAudioClips: Math.floor(positiveOr(source['maxAudioClips'], preset.maxAudioClips)),
    maxAudioSeconds: positiveOr(source['maxAudioSeconds'], preset.maxAudioSeconds)
  }
}

export const AuditIssueSchema = z.object({
  level: z.enum(['error', 'warn']),
  code: z.string(),
  message: z.string()
})
export type AuditIssue = z.infer<typeof AuditIssueSchema>

export const AuditReportSchema = z.object({
  ok: z.boolean(),
  nodeCount: z.number().int().nonnegative(),
  issues: z.array(AuditIssueSchema).default([])
})
export type AuditReport = z.infer<typeof AuditReportSchema>

export const WorkflowProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.enum(['runninghub']),
  workflowId: z.string(),
  sourceGraphPath: z.string().optional(),
  neededSlots: z.array(z.number().int().positive()).default([]),
  slotPolicy: SlotPolicySchema.default('derive'),
  mapping: z.object({
    prompt: NodeSlotSchema.optional(),
    width: NodeSlotSchema.optional(),
    height: NodeSlotSchema.optional(),
    length: NodeSlotSchema.optional(),
    imageSlots: z.array(NodeSlotSchema).default([]),
    required: z.array(NodeSlotSchema).default([])
  }),
  capability: WorkflowCapabilitySchema,
  derived: z.array(DerivedVariantSchema).default([]),
  audit: AuditReportSchema.optional(),
  verifiedAt: z.string().optional()
})
export type WorkflowProfile = z.infer<typeof WorkflowProfileSchema>

/* ---------- 生成 / 审批 / 授权 ---------- */

export const GenerationSchema = z.object({
  id: z.string(),
  segmentId: z.string(),
  version: z.number().int().positive(),
  provider: z.string(),
  workflowProfileId: z.string().optional(),
  request: z.record(z.string(), z.unknown()),
  file: z.string().optional(),
  cost: CostSchema.optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
  state: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  errorCode: z.string().optional()
})
export type Generation = z.infer<typeof GenerationSchema>

export const ApprovalSchema = z.object({
  id: z.string(),
  segmentId: z.string(),
  version: z.number().int().positive(),
  verdict: z.enum(['pass', 'redraw', 'edit']),
  note: z.string().optional(),
  at: z.string()
})
export type Approval = z.infer<typeof ApprovalSchema>

export const GrantSchema = z.object({
  id: z.string(),
  scope: z.enum(['single', 'batch', 'project']),
  budgetCap: z.number().nonnegative().optional(),
  budgetUsed: z.number().nonnegative().default(0),
  expiresAt: z.string().optional(),
  revokedAt: z.string().optional()
})
export type Grant = z.infer<typeof GrantSchema>

/* ---------- 质检（含音色） ---------- */

export const QcFindingSchema = z.object({
  id: z.string(),
  segmentId: z.string(),
  version: z.number().int().positive(),
  kind: z.enum([
    'dialogue_mismatch',
    'text_on_screen',
    'face_mismatch',
    'attribute_mismatch',
    'speaker_mismatch',
    'mechanical'
  ]),
  severity: z.enum(['info', 'warn', 'error']),
  atSec: z.number().nonnegative().optional(),
  detail: z.string(),
  evidencePath: z.string().optional()
})
export type QcFinding = z.infer<typeof QcFindingSchema>
