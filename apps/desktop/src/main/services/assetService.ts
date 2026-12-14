import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  PHASE_IMAGES_FEATURE,
  appError,
  ScriptStructuredSchema,
  isNightSceneName,
  isNightTimeValue,
  isPendingScene,
  nightSceneName,
  normalizeModelCapability,
  parseRefOverride,
  sceneBaseName,
  sceneIsNightOnly,
  sceneTimeOfDay
} from '@dc/contracts'
import type { ModelCapabilityLimits, Phase, ScriptScene, SegmentRefOverrideItem } from '@dc/contracts'
import { resolveSegmentRef } from './episodeService'
import { parseAssetFeatures } from './extractionAssetSync'
import { buildSegmentText, phaseLabelSuffix, pickPhaseImage, readAssetPhases } from './assetPhaseRefs'
import { inferSegmentScene } from './sceneInference'

export type AssetKind = 'character' | 'scene' | 'prop' | 'generated'

export interface AssetImage {
  path: string
  sha256: string
  bytes: number
  /** 角色/场景阶段图归属；普通资产图没有 */
  phaseId?: string
  /** 场景四视图角色：main / reverse / top / oblique */
  viewRole?: string
}

export interface AssetInfo {
  id: string
  kind: AssetKind
  name: string
  status: string
  images: AssetImage[]
  /** 资产特征：场景/道具的提示词、夜图变体信息等。 */
  features: Record<string, unknown>
}

/** manifest 的阻断项：生成入口必须拒绝并提示用户补场景图 / 重新选图。 */
export interface ManifestBlocking {
  code: 'MISSING_SCENE' | 'OVERRIDE_INVALID' | 'MISSING_REF_FILE'
  message: string
}

/** manifest 当前生效的模型能力（来自所选档案或最近一次使用的档案）。 */
export interface ManifestCapability extends ModelCapabilityLimits {
  profileId: string | null
  profileName: string | null
}

/** 参考图来源：手动绑定，或按角色/场景/道具自动解析。 */
export interface ManifestRef {
  order: number
  assetId: string
  name: string
  path: string
  exists: boolean
  /** 手动 / 角色:xxx / 场景:xxx / 道具:xxx */
  source: string
  /** true = segment.cast 手动绑定；false = 本次自动补位 */
  manual: boolean
}

/** 图片管理（删除 / 设为标准 / 上传）的结果：始终返回改完之后的完整列表。 */
export interface AssetImageMutation {
  assetId: string
  images: AssetImage[]
  status: string
  /** 本次新增或移除的那张图 */
  image?: AssetImage
  /** 面向用户的说明（例如「文件仍保留在磁盘」） */
  message: string
}

export interface AssetService {
  list(input: { projectPath: string }): AssetInfo[]
  upsert(input: { projectPath: string; kind: AssetKind; name: string; filePath?: string }): AssetInfo
  setPrompt(input: { projectPath: string; assetId: string; prompt: string }): AssetInfo
  /**
   * 从资产里移除一张图（软移除）：只改 asset.images，磁盘文件保留，避免误删后无法恢复。
   * 移除标准图后 latestEntry 自动回退到数组最后一张；移除到空 → status=missing。
   */
  removeImage(input: { projectPath: string; assetId: string; path: string }): AssetImageMutation
  /** 设为标准图：该项 viewRole=main，其余项的 main 清掉（唯一性由这里保证）。 */
  setMainImage(input: { projectPath: string; assetId: string; path: string }): AssetImageMutation
  /** 手动上传：复制到 资产/上传/<kind>-<name>-<时间戳>.<ext>，按现有 sha256 逻辑登记并设为标准图。 */
  uploadImage(input: { projectPath: string; assetId: string; sourcePath: string }): AssetImageMutation
  bind(input: {
    projectPath: string
    segmentNo: number
    episodeId?: string
    assetIds: string[]
  }): { segmentNo: number; cast: string[] }
  gap(input: { projectPath: string }): { segmentNo: number; reason: string }[]
  /** 保存段级手动参考图覆盖（空数组 = 恢复自动）。 */
  setRefOverride(input: {
    projectPath: string
    segmentNo: number
    episodeId?: string
    refs: SegmentRefOverrideItem[]
  }): { segmentNo: number; refs: SegmentRefOverrideItem[] }
  /** 恢复自动：清空该段覆盖。 */
  clearRefOverride(input: { projectPath: string; segmentNo: number; episodeId?: string }): {
    segmentNo: number
    refs: SegmentRefOverrideItem[]
  }
  manifest(input: {
    projectPath: string
    segmentNo: number
    episodeId?: string
    profileId?: string
    /** 手动指定某资产用哪个阶段图（优先于 trigger 命中与根阶段） */
    phaseHints?: { assetName: string; phaseId: string }[]
  }): {
    refs: ManifestRef[]
    warnings: string[]
    blocking?: ManifestBlocking
    capability: ManifestCapability
    /** 非空 = 该段处于手动覆盖模式（按此顺序生效）；空 = 自动 */
    refOverride: SegmentRefOverrideItem[]
  }
  consistency(input: { projectPath: string }): { issues: { level: string; code: string; message: string }[] }
}

/** 未知模型的默认参考图上限；实际值按工作流档案 capability 解析。 */
const DEFAULT_MAX_REFS = 9
const SKIP_SPEAKERS = new Set(['未知', '旁白'])
const IMPORTANCE_RANK: Record<string, number> = { lead: 0, support: 1, npc: 2 }

interface AssetRow {
  id: string
  kind: AssetKind
  name: string
  aliases: string[]
  images: AssetImage[]
  features: Record<string, unknown>
}

interface ImageEntry {
  asset: AssetRow
  image: AssetImage
}

const VIDEO_FILE_RE = /\.(mp4|mov|webm|mkv|avi)$/i

/** 过滤历史遗留的纯视频 generated 资产（早期版本误把成片 .mp4 写进 asset 表，导致资产页出现裂图卡片）。 */
function isLegacyVideoGeneratedAsset(kind: string, images: readonly { path: string }[]): boolean {
  return kind === 'generated' && images.length > 0 && images.every((img) => VIDEO_FILE_RE.test(img.path))
}

function assetsOf(db: DatabaseSync): AssetRow[] {
  const rows = db.prepare('SELECT id, kind, name, aliases, images, features FROM asset ORDER BY rowid').all() as Record<
    string,
    unknown
  >[]
  return rows
    .map((row) => ({
      id: String(row['id']),
      kind: String(row['kind']) as AssetKind,
      name: String(row['name']),
      aliases: parseAliases(row['aliases']),
      images: row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : [],
      features: parseAssetFeatures(row['features'])
    }))
    .filter((asset) => !isLegacyVideoGeneratedAsset(asset.kind, asset.images))
}

interface SceneResolution {
  scene: string
  asset: AssetRow | null
  image: AssetImage | null
  manual: boolean
  /** 命中的阶段（trigger / 手动指定 / 根阶段），用于 source 标签 */
  phase: Phase | null
  blocking: ManifestBlocking | null
}

/** phaseHints → 资产名 → 阶段 id；同名多次指定取最后一次。 */
function phaseHintMap(phaseHints?: { assetName: string; phaseId: string }[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const hint of phaseHints ?? []) {
    const assetName = (hint.assetName ?? '').trim()
    const phaseId = (hint.phaseId ?? '').trim()
    if (!assetName || !phaseId) continue
    map.set(assetName, phaseId)
  }
  return map
}

function sceneMissingMessage(segmentNo: number, scene: string, reason: 'empty' | 'pending' | 'no_asset' | 'missing_file'): string {
  if (reason === 'pending') {
    return `第 ${segmentNo} 段缺场景图：场景为「${scene}」，请先到剧本/分镜页确认场景`
  }
  if (reason === 'empty') {
    return `第 ${segmentNo} 段缺场景图：该段还没有绑定场景，请先到剧本/分镜页确认场景`
  }
  if (reason === 'missing_file') {
    return `第 ${segmentNo} 段缺场景图：场景图文件缺失，请先在资产页重新生成/绑定「${scene}」的场景图`
  }
  return `第 ${segmentNo} 段缺场景图：请先在资产页生成/绑定「${scene}」的场景图`
}

function capabilityRow(
  db: DatabaseSync,
  profileId?: string
): { id: string; name: string; workflowId: string; capability: unknown } | null {
  const select = 'SELECT id, name, workflow_id, capability FROM workflow_profile'
  if (profileId) {
    const row = db.prepare(`${select} WHERE id = ?`).get(profileId) as
      | { id: string; name: string; workflow_id: string; capability: string | null }
      | undefined
    return row ? { id: row.id, name: row.name, workflowId: row.workflow_id, capability: parseJson(row.capability) } : null
  }
  const used = db
    .prepare('SELECT workflow_profile_id FROM generation WHERE workflow_profile_id IS NOT NULL ORDER BY rowid DESC LIMIT 1')
    .get() as { workflow_profile_id: string } | undefined
  if (used?.workflow_profile_id) {
    const row = db.prepare(`${select} WHERE id = ?`).get(used.workflow_profile_id) as
      | { id: string; name: string; workflow_id: string; capability: string | null }
      | undefined
    if (row) return { id: row.id, name: row.name, workflowId: row.workflow_id, capability: parseJson(row.capability) }
  }
  const latest = db.prepare(`${select} ORDER BY rowid DESC LIMIT 1`).get() as
    | { id: string; name: string; workflow_id: string; capability: string | null }
    | undefined
  return latest
    ? { id: latest.id, name: latest.name, workflowId: latest.workflow_id, capability: parseJson(latest.capability) }
    : null
}

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return null
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return null
  }
}

export function resolveProfileCapability(db: DatabaseSync, profileId?: string): ManifestCapability {
  const row = capabilityRow(db, profileId)
  if (!row) {
    return { maxImages: DEFAULT_MAX_REFS, maxAudioClips: 3, maxAudioSeconds: 15, profileId: null, profileName: null }
  }
  const limits = normalizeModelCapability(row.capability, { name: row.name, workflowId: row.workflowId })
  return { ...limits, profileId: row.id, profileName: row.name }
}

/**
 * 场景解析：手动 cast 里的场景资产优先；没有则按 segment.scene 名字自动找（夜戏优先夜图）。
 * 返回 blocking 时表示没有“可用”场景图（无场景 / 待确认 / 无资产 / 无图 / 文件缺失）。
 */
export function resolveSegmentScene(
  db: DatabaseSync,
  projectPath: string,
  segmentNo: number,
  episodeId?: string,
  phaseHints?: { assetName: string; phaseId: string }[]
): SceneResolution {
  // 多集段号会重复：先定集再取段，旧调用不传 episodeId 时落到默认集
  const ref = resolveSegmentRef(db, segmentNo, episodeId)
  if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
  const seg = db.prepare('SELECT id, scene, "cast" FROM segment WHERE id = ?').get(ref.id) as
    | { id: string; scene: string | null; cast: string | null }
    | undefined
  if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
  let named = (seg.scene ?? '').trim()
  const assets = assetsOf(db)
  const byId = new Map(assets.map((a) => [a.id, a]))
  const cast = seg.cast ? (JSON.parse(seg.cast) as string[]) : []
  const manualScenes = cast
    .map((id) => byId.get(id))
    .filter((a): a is AssetRow => Boolean(a && a.kind === 'scene'))
  // 阶段选图：段提示词 + 镜头台词/画面描述里命中的 trigger
  const promptRow = db
    .prepare('SELECT text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
    .get(seg.id) as { text: string } | undefined
  const shots = db.prepare('SELECT line, visual FROM shot WHERE segment_id = ? ORDER BY no').all(seg.id) as {
    line: string | null
    visual: string | null
  }[]
  const segmentText = buildSegmentText(promptRow?.text ?? '', shots)
  const hints = phaseHintMap(phaseHints)
  const phasePick = (asset: AssetRow): { image: AssetImage | null; phase: Phase | null } => {
    const picked = pickPhaseImage(asset.images, readAssetPhases(asset.features), {
      text: segmentText,
      hintPhaseId: hints.get(asset.name)
    })
    return { image: picked.pick?.image ?? null, phase: picked.pick?.phase ?? null }
  }

  // 手动 cast 里的场景资产也算有场景：优先于 segment.scene 名字自动匹配
  for (const asset of manualScenes.slice().reverse()) {
    const picked = phasePick(asset)
    const image = picked.image ?? asset.images[asset.images.length - 1]
    if (!image) continue
    const scene = named || asset.name
    const abs = join(projectPath, image.path)
    return {
      scene,
      asset,
      image,
      phase: picked.phase,
      manual: true,
      blocking: existsSync(abs) ? null : { code: 'MISSING_SCENE', message: sceneMissingMessage(segmentNo, scene, 'missing_file') }
    }
  }
  if (manualScenes.length > 0) {
    const scene = named || manualScenes[0]!.name
    return {
      scene,
      asset: manualScenes[0]!,
      image: null,
      phase: null,
      manual: true,
      blocking: { code: 'MISSING_SCENE', message: sceneMissingMessage(segmentNo, scene, 'no_asset') }
    }
  }

  if (!named) {
    // segment.scene 为空但有可推断场景：先回退，避免旧项目全部被场景门禁拦死
    named = inferSegmentScene(db, seg.id)?.scene ?? ''
  }
  if (!named) {
    return {
      scene: named,
      asset: null,
      image: null,
      phase: null,
      manual: false,
      blocking: { code: 'MISSING_SCENE', message: sceneMissingMessage(segmentNo, named, 'empty') }
    }
  }
  if (isPendingScene(named)) {
    return {
      scene: named,
      asset: null,
      image: null,
      phase: null,
      manual: false,
      blocking: { code: 'MISSING_SCENE', message: sceneMissingMessage(segmentNo, named, 'pending') }
    }
  }

  const sceneAssets = assets.filter((a) => a.kind === 'scene')
  const baseName = sceneBaseName(named)
  const dayAssets = sceneAssets.filter((a) => !isNightSceneName(a.name) && a.features['variant'] !== 'night')
  const exact = (name: string): ImageEntry | null => latestEntry(sceneAssets.filter((a) => a.name === name))
  const entry = isNightSceneSegment(named, extractionScenes(db), promptRow?.text ?? '')
    ? exact(nightSceneName(baseName)) ?? exact(baseName) ?? matchSceneAssetEntry(dayAssets, baseName)
    : exact(baseName) ?? matchSceneAssetEntry(dayAssets, named)
  if (!entry) {
    return {
      scene: named,
      asset: null,
      image: null,
      phase: null,
      manual: false,
      blocking: { code: 'MISSING_SCENE', message: sceneMissingMessage(segmentNo, named, 'no_asset') }
    }
  }
  // 自动匹配到的场景资产也可能有阶段树（被毁/翻新）：命中阶段就用阶段图
  const picked = phasePick(entry.asset)
  const image = picked.image ?? entry.image
  const abs = join(projectPath, image.path)
  return {
    scene: named,
    asset: entry.asset,
    image,
    phase: picked.phase,
    manual: false,
    blocking: existsSync(abs) ? null : { code: 'MISSING_SCENE', message: sceneMissingMessage(segmentNo, named, 'missing_file') }
  }
}

/** 读取某段的 ref_override；NULL/坏数据 = 自动（空数组）。 */
function readSegmentOverride(db: DatabaseSync, segmentId: string): SegmentRefOverrideItem[] {
  const row = db.prepare('SELECT ref_override FROM segment WHERE id = ?').get(segmentId) as
    | { ref_override: string | null }
    | undefined
  return parseRefOverride(row?.ref_override)
}

/**
 * 手动参考图补充：自动结果原样保留，手动项按保存顺序追加。
 * - 自动图先占位，同一路径的手动图不再重复（按路径去重，自动优先）；
 * - 总数受 capability.maxImages 截断，被截断/失效项只 warning，不改变自动结果；
 * - 手动图文件缺失仍 blocking（生成前必须补图）；
 * - 场景门禁只看自动解析结果：自动没有场景图时由 resolveAutoRefs 返回 blocking。
 */
function appendManualRefs(input: {
  autoRefs: ManifestRef[]
  items: SegmentRefOverrideItem[]
  assets: AssetRow[]
  capability: ManifestCapability
  projectPath: string
  warnings: string[]
  blocking?: ManifestBlocking
  segmentNo: number
}): { refs: ManifestRef[]; warnings: string[]; blocking?: ManifestBlocking } {
  const byId = new Map(input.assets.map((asset) => [asset.id, asset]))
  const refs = input.autoRefs.map((ref, index) => ({ ...ref, order: index + 1 }))
  const warnings = [...input.warnings]
  const seen = new Set(refs.map((ref) => pathKey(input.projectPath, ref.path)))
  const missingFiles: string[] = []
  let invalid = 0
  let truncated = 0
  for (const item of input.items) {
    const asset = byId.get(item.assetId)
    if (!asset) {
      invalid++
      warnings.push(`手动参考图失效：资产已删除（${item.name || item.assetId}）`)
      continue
    }
    const image = asset.images.find((entry) => entry.path === item.path)
    if (!image) {
      invalid++
      warnings.push(`手动参考图失效：资产「${asset.name}」里已没有这张图，请重新选图`)
      continue
    }
    const key = pathKey(input.projectPath, image.path)
    const exists = existsSync(join(input.projectPath, image.path))
    // 手动选中的图文件缺失时即使和自动图重复也要拦：用户明确指定了这张图
    if (!exists) missingFiles.push(asset.name)
    if (seen.has(key)) continue
    if (refs.length >= input.capability.maxImages) {
      truncated++
      continue
    }
    seen.add(key)
    refs.push({
      order: refs.length + 1,
      assetId: asset.id,
      name: asset.name,
      path: image.path,
      exists,
      source: '手动',
      manual: true
    })
  }
  if (truncated > 0) {
    warnings.push(`手动补充参考图超过 ${input.capability.maxImages} 张上限，已截断 ${truncated} 张`)
  }
  if (invalid > 0 && refs.length === 0) {
    return {
      refs,
      warnings,
      blocking: {
        code: 'OVERRIDE_INVALID',
        message: `第 ${input.segmentNo} 段手动参考图全部失效：请重新选图`
      }
    }
  }
  if (missingFiles.length > 0) {
    return {
      refs,
      warnings,
      blocking: {
        code: 'MISSING_REF_FILE',
        message: `第 ${input.segmentNo} 段手动参考图文件缺失：${missingFiles.join('、')}，请重新选图`
      }
    }
  }
  return {
    refs,
    warnings,
    ...(input.blocking ? { blocking: input.blocking } : {})
  }
}

/** 生成入口门禁：没有可用场景图（或手动列表不可用）直接抛错，并带上可操作的错误文案。 */
export function assertSegmentScene(
  db: DatabaseSync,
  projectPath: string,
  segmentNo: number,
  episodeId?: string,
  _profileId?: string
): SceneResolution {
  const ref = resolveSegmentRef(db, segmentNo, episodeId)
  if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
  // 门禁只看自动场景解析：手动图是补充，不能替代自动场景，也不能绕过缺场景
  const resolved = resolveSegmentScene(db, projectPath, segmentNo, episodeId)
  if (resolved.blocking) throw appError('validate', resolved.blocking.code, resolved.blocking.message)
  // 手动补充图被删/资产里换图后，生成前必须拦住，避免带缺图任务
  const override = readSegmentOverride(db, ref.id)
  if (override.length > 0) {
    const byId = new Map(assetsOf(db).map((asset) => [asset.id, asset]))
    const missing: string[] = []
    for (const item of override) {
      const asset = byId.get(item.assetId)
      const image = asset?.images.find((entry) => entry.path === item.path)
      if (!asset || !image) continue
      if (!existsSync(join(projectPath, image.path))) missing.push(asset.name)
    }
    if (missing.length > 0) {
      throw appError(
        'validate',
        'MISSING_REF_FILE',
        `第 ${segmentNo} 段手动参考图文件缺失：${missing.join('、')}，请重新选图`
      )
    }
  }
  return resolved
}


function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** 手动上传只收这几种格式：生图落盘也是 png/jpg，避免把 svg/动图当参考图。 */
const UPLOAD_IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

/** 文件名里去掉路径分隔符与 Windows 非法字符，避免上传时把文件写到奇怪的地方。 */
function safeFileStem(value: string): string {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return cleaned || 'asset'
}

/**
 * 把 target 指的那张图设为标准图（viewRole=main），其它项只清掉 main。
 * 场景四视图的 reverse/top/oblique 是机位语义，不属于「谁当标准图」，必须保留。
 */
function markMainImage(images: AssetImage[], target: string): void {
  for (const item of images) {
    if (item.path === target) item.viewRole = 'main'
    else if (item.viewRole === 'main') delete item.viewRole
  }
}

/** 删图后把 features.phaseImages 里指向该图的阶段索引清掉，避免阶段封面指向已隐藏的图。 */
function dropPhaseImageRef(features: Record<string, unknown>, path: string): void {
  const raw = features[PHASE_IMAGES_FEATURE]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const map = raw as Record<string, unknown>
  let changed = false
  for (const key of Object.keys(map)) {
    if (map[key] === path) {
      delete map[key]
      changed = true
    }
  }
  if (changed) features[PHASE_IMAGES_FEATURE] = map
}

function parseAliases(raw: unknown): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : []
  } catch {
    return []
  }
}

/** 单张资产的首选图：优先 viewRole=main（用户设的「标准图」），否则数组最后一张。 */
function preferredImage(asset: { images: AssetImage[] }): AssetImage | null {
  // 场景四视图是备用机位：默认取图必须回到「主视图」，不能被后生成的对向/俯视顶掉
  return [...asset.images].reverse().find((img) => img.viewRole === 'main') ?? asset.images[asset.images.length - 1] ?? null
}

/** 顺序子序列判断：用于兼容重抽时场景名略微拉长（如「山西瑞康门店外」↔「山西瑞康门店门头正门外」）。 */
function isOrderedSubsequence(short: string, long: string): boolean {
  if (short.length < 3 || short.length > long.length) return false
  let i = 0
  for (let j = 0; j < long.length && i < short.length; j++) {
    if (short[i] === long[j]) i++
  }
  return i === short.length
}

/** 在带图的场景资产里找最匹配 target 的条目：精确 > 包含 > 顺序子序列，避开空图同名占位资产。 */
function matchSceneAssetEntry(rows: AssetRow[], target: string): ImageEntry | null {
  const ready = rows.filter((a) => a.images.length > 0)
  let bestAsset: AssetRow | null = null
  let bestScore = 0
  for (const asset of ready) {
    const candidates = [asset.name, ...asset.aliases].filter(Boolean)
    let score = 0
    for (const name of candidates) {
      let s = 0
      if (name === target) s = 3
      else if (name.includes(target) || target.includes(name)) s = 2
      else if (isOrderedSubsequence(name, target) || isOrderedSubsequence(target, name)) s = 1
      if (s > score) score = s
    }
    if (score === 0) continue
    if (bestAsset === null || score > bestScore || (score === bestScore && asset.name.length < bestAsset.name.length)) {
      bestAsset = asset
      bestScore = score
    }
  }
  return bestAsset ? latestEntry(ready.filter((a) => a.name === bestAsset!.name)) : null
}

const CALL_PREFIX_RE = /^(?:小|老|大|阿)(?=[\u4e00-\u9fa5]{1,2}$)/
const CALL_SUFFIX_RE =
  /(?:小姐姐|小哥哥|大姐|大哥|大叔|阿姨|老师|老板|师傅|先生|女士|小姐|同志|医生|警官|队长|经理|主任|部长|院长|校长|姐姐|哥哥|叔叔|妹妹|弟弟|姐|哥|叔|姨|伯|爷|奶|总|董|工|师|导)$/
const GENERIC_CALL_CORE = new Set(['主', '人', '男', '女', '客', '员', '生', '师', '工', '警', '医', '保', '路', '群', '众', '店', '播'])

/**
 * 称呼/昵称安全匹配（仅当精确名与别名都没命中时作为兜底）：
 * 1. 互为包含且较短方 ≥2 字（如「张菊兰」↔「菊兰」、「张菊兰（兰姐）」↔「兰姐」），唯一命中才认；
 * 2. 剥离常见中文称呼前/后缀得到核心字根（如「兰姐」→「兰」、「老张」→「张」、「陈总」→「陈」），
 *    仅当在带图角色资产里**唯一**命中一人时关联（多人同字绝不猜错）。
 */
export function matchCharacterAssetByCallName<T extends { name: string; aliases: string[]; images: AssetImage[] }>(
  rows: T[],
  speaker: string
): T | null {
  const target = speaker.trim()
  if (!target) return null
  const ready = rows.filter((a) => a.images.length > 0)
  if (ready.length === 0) return null

  // 1. 互为包含（较短方 ≥2 字）
  if (target.length >= 2) {
    const containsHits = ready.filter((asset) =>
      [asset.name, ...asset.aliases]
        .map((n) => n.trim())
        .filter((n) => n.length >= 2)
        .some((n) => n.includes(target) || target.includes(n))
    )
    if (containsHits.length === 1) return containsHits[0]!
  }

  // 2. 剥离中文称呼前/后缀得到核心字根
  const core = target.replace(CALL_SUFFIX_RE, '').replace(CALL_PREFIX_RE, '').trim()
  if (!core || core === target || core.length > 3) return null
  if (!/^[\u4e00-\u9fa5]+$/.test(core)) return null
  if (core.length === 1 && GENERIC_CALL_CORE.has(core)) return null

  const coreHits = ready.filter((asset) =>
    [asset.name, ...asset.aliases]
      .map((n) => n.trim())
      .filter(Boolean)
      .some((n) => n.includes(core))
  )
  return coreHits.length === 1 ? coreHits[0]! : null
}

/** 资产所有图片按入库顺序展开，最后一张就是最新生成的图；标准图优先。 */
function latestEntry(rows: AssetRow[]): ImageEntry | null {
  let latest: ImageEntry | null = null
  for (const asset of rows) {
    const image = preferredImage(asset)
    if (image) latest = { asset, image }
  }
  return latest
}

function pathKey(projectPath: string, path: string): string {
  const abs = resolve(projectPath, path).replace(/\\/g, '/')
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** 提示词里出现这些词时按夜景处理（场景 timeOfDay 只有「白天+夜晚」两可时用）。 */
const NIGHT_PROMPT_RE = /夜晚|夜里|深夜|夜幕|入夜|晚上/

/** 读取抽取结果里的场景表；旧数据/坏数据返回空数组，不影响 manifest。 */
function extractionScenes(db: DatabaseSync): ScriptScene[] {
  try {
    const row = db
      .prepare('SELECT structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid DESC LIMIT 1')
      .get() as { structured: string } | undefined
    if (!row) return []
    const parsed = ScriptStructuredSchema.safeParse(JSON.parse(row.structured))
    return parsed.success ? (parsed.data.extraction?.scenes ?? []) : []
  } catch {
    return []
  }
}

/** 段场景是否夜戏：`场景名·夜` 后缀、抽取时段只有夜、或提示词明确写夜景。 */
function isNightSceneSegment(scene: string, scenes: ScriptScene[], prompt: string): boolean {
  if (isNightSceneName(scene)) return true
  const base = sceneBaseName(scene)
  const matched = scenes.find((item) => item.name.trim() === base)
  if (matched && sceneIsNightOnly(matched)) return true
  if (matched && sceneTimeOfDay(matched).some((value) => isNightTimeValue(value)) && NIGHT_PROMPT_RE.test(prompt)) {
    return true
  }
  return NIGHT_PROMPT_RE.test(prompt)
}

export function createAssetService(deps: { getDb: (path: string) => DatabaseSync | null }): AssetService {
  function projectId(db: DatabaseSync): string {
    const row = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
    if (!row) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
    return row.id
  }

  function rowToInfo(row: Record<string, unknown>): AssetInfo {
    return {
      id: String(row['id']),
      kind: String(row['kind']) as AssetKind,
      name: String(row['name']),
      status: String(row['status']),
      images: row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : [],
      features: parseAssetFeatures(row['features'])
    }
  }

  /**
   * 解析一段的参考图：场景图 → 角色人设图（主角优先）→ 道具图。
   * 场景缺失时返回 blocking（生成入口据此拒绝）；道具只在还有空位时加入，满位丢弃并记 warning。
   * 手动 cast 仍优先，但归入对应类别（场景资产算场景，角色算角色，道具算道具）。
   */
  function resolveManifest(
    db: DatabaseSync,
    projectPath: string,
    segmentNo: number,
    profileId?: string,
    episodeId?: string,
    phaseHints?: { assetName: string; phaseId: string }[]
  ): {
    refs: ManifestRef[]
    warnings: string[]
    blocking?: ManifestBlocking
    capability: ManifestCapability
    refOverride: SegmentRefOverrideItem[]
  } {
    // 与场景解析同一套集内取段，避免跨集同号段拿错 cast
    const ref = resolveSegmentRef(db, segmentNo, episodeId)
    if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
    const seg = db.prepare('SELECT id, scene, "cast" FROM segment WHERE id = ?').get(ref.id) as
      | { id: string; scene: string | null; cast: string | null }
      | undefined
    if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
    // 闭包（resolveAutoRefs）里保留窄化后的值，避免 TS 认为 seg 可能为 undefined
    const segRowId = seg.id
    const segRowCast = seg.cast

    const assets = assetsOf(db)
    const byId = new Map(assets.map((a) => [a.id, a]))
    const capability = resolveProfileCapability(db, profileId)

    // 手动参考图 = 自动结果的补充：自动永远先生成，手动项追加在后、按路径去重、总数截断
    const refOverride = readSegmentOverride(db, ref.id)
    if (refOverride.length === 0) return resolveAutoRefs()
    const auto = resolveAutoRefs()
    const merged = appendManualRefs({
      autoRefs: auto.refs,
      items: refOverride,
      assets,
      capability,
      projectPath,
      warnings: auto.warnings,
      ...(auto.blocking ? { blocking: auto.blocking } : {}),
      segmentNo
    })
    return { ...merged, capability, refOverride }

    /** 自动解析：场景 → 角色（主角优先）→ 道具；手动项在调用方追加。 */
    function resolveAutoRefs(): {
      refs: ManifestRef[]
      warnings: string[]
      blocking?: ManifestBlocking
      capability: ManifestCapability
      refOverride: SegmentRefOverrideItem[]
    } {
    const sceneRes = resolveSegmentScene(db, projectPath, segmentNo, episodeId, phaseHints)
    const warnings: string[] = []
    if (sceneRes.blocking) warnings.push(sceneRes.blocking.message)

    // 段文本 = 最新提示词 + 该段镜头台词/画面描述，阶段 trigger 命中用
    const promptRow = db
      .prepare('SELECT text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
      .get(segRowId) as { text: string } | undefined
    const prompt = promptRow?.text ?? ''
    const shots = db
      .prepare('SELECT speaker, line, visual, scene_index FROM shot WHERE segment_id = ? ORDER BY no')
      .all(segRowId) as {
      speaker: string | null
      line: string | null
      visual: string | null
      scene_index: number | null
    }[]
    const segmentText = buildSegmentText(prompt, shots)
    const hints = phaseHintMap(phaseHints)
    const phaseHostNames = new Set(
      assets.filter((asset) => asset.kind === 'character' || asset.kind === 'scene').map((asset) => asset.name)
    )
    for (const assetName of hints.keys()) {
      if (!phaseHostNames.has(assetName)) warnings.push(`手动指定的阶段资产不存在：${assetName}`)
    }

    /** 角色/场景按阶段选图：手动指定 > trigger 命中 > 根阶段 > 最新图兜底。 */
    function phasePickFor(asset: AssetRow, label: string): { image: AssetImage | null; phase: Phase | null } {
      const picked = pickPhaseImage(asset.images, readAssetPhases(asset.features), {
        text: segmentText,
        hintPhaseId: hints.get(asset.name)
      })
      for (const warning of picked.warnings) warnings.push(`${label}：${warning}`)
      // 没命中任何阶段（无阶段 / 阶段都没图）时，交给「标准图」决定用哪张，而不是死认最后一张
      const fallback = picked.pick?.phase ? null : preferredImage(asset)
      return { image: fallback ?? picked.pick?.image ?? null, phase: picked.pick?.phase ?? null }
    }

    const refs: ManifestRef[] = []
    const seen = new Set<string>()

    function add(asset: AssetRow, image: AssetImage, source: string, manual: boolean): boolean {
      const key = pathKey(projectPath, image.path)
      if (seen.has(key)) return true
      if (refs.length >= capability.maxImages) return false
      seen.add(key)
      refs.push({
        order: refs.length + 1,
        assetId: asset.id,
        name: asset.name,
        path: image.path,
        exists: existsSync(join(projectPath, image.path)),
        source,
        manual
      })
      return true
    }

    function latest(asset: AssetRow): AssetImage | null {
      // 与 latestEntry 同一套首选规则：手动绑定的角色/画面提到的角色也要认「标准图」
      return preferredImage(asset)
    }

    const cast = segRowCast ? (JSON.parse(segRowCast) as string[]) : []
    const castAssets: AssetRow[] = []
    for (const id of cast) {
      const asset = byId.get(id)
      if (!asset) {
        warnings.push(`手动绑定的参考资产不存在：${id}`)
        continue
      }
      castAssets.push(asset)
    }
    const manualScenes = castAssets.filter((a) => a.kind === 'scene')
    const manualCharacters = castAssets.filter((a) => a.kind === 'character')
    const manualProps = castAssets.filter((a) => a.kind === 'prop')

    // a. 场景图必须排第一：手动 cast 的场景资产已经由 resolveSegmentScene 解析出来
    if (sceneRes.asset && sceneRes.image) {
      add(
        sceneRes.asset,
        sceneRes.image,
        sceneRes.manual ? `手动${phaseLabelSuffix(sceneRes.phase)}` : `场景:${sceneRes.scene}${phaseLabelSuffix(sceneRes.phase)}`,
        sceneRes.manual
      )
    } else if (manualScenes.length > 0) {
      const hasImage = manualScenes.some((a) => a.images.length > 0)
      if (!hasImage) warnings.push(`手动绑定的场景「${manualScenes[0]!.name}」没有图片`)
    }

    // a2. 单段跨场景时（如 12s 信息流 3 镜：室外 → 室内货架 → 室外），自动补挂该段其余镜头用到的场景图
    const scriptScenes = extractionScenes(db)
    if (scriptScenes.length > 1) {
      const sceneAssets = assets.filter((a) => a.kind === 'scene')
      const daySceneAssets = sceneAssets.filter((a) => !isNightSceneName(a.name) && a.features['variant'] !== 'night')
      const seenSceneIdx = new Set<number>()
      for (const shot of shots) {
        const idx = Number(shot.scene_index)
        if (!Number.isInteger(idx) || idx < 1 || seenSceneIdx.has(idx)) continue
        seenSceneIdx.add(idx)
        const sceneDef = scriptScenes[idx - 1]
        const sceneName = sceneDef?.name?.trim()
        if (!sceneName) continue
        const base = sceneBaseName(sceneName)
        const night = isNightSceneSegment(sceneName, scriptScenes, prompt)
        const hit = night
          ? latestEntry(sceneAssets.filter((a) => a.name === nightSceneName(base))) ??
            latestEntry(sceneAssets.filter((a) => a.name === base)) ??
            matchSceneAssetEntry(daySceneAssets, base)
          : latestEntry(sceneAssets.filter((a) => a.name === base)) ?? matchSceneAssetEntry(daySceneAssets, sceneName)
        if (!hit) continue
        const picked = phasePickFor(hit.asset, `场景「${sceneName}」`)
        const image = picked.image ?? hit.image
        add(hit.asset, image, `场景:${sceneName}${phaseLabelSuffix(picked.phase)}`, false)
      }
    }

    // b. 角色：主角优先；手绑角色与自动解析角色一起排序，同重要度时手动优先
    const characterRows = db.prepare('SELECT name, aliases, importance FROM character').all() as {
      name: string
      aliases: string | null
      importance: string
    }[]
    const importance = new Map<string, string>()
    for (const row of characterRows) {
      importance.set(row.name, row.importance)
      for (const alias of parseAliases(row.aliases)) importance.set(alias, row.importance)
    }
    const rankOfAsset = (asset: AssetRow): number => {
      for (const name of [asset.name, ...asset.aliases]) {
        const rank = IMPORTANCE_RANK[importance.get(name) ?? '']
        if (rank !== undefined) return rank
      }
      return 3
    }
    const characterCandidates: {
      asset: AssetRow
      image: AssetImage
      source: string
      manual: boolean
      order: number
      rank: number
    }[] = []
    manualCharacters.forEach((asset, index) => {
      const picked = phasePickFor(asset, `角色「${asset.name}」`)
      const image = picked.image ?? latest(asset)
      if (!image) {
        warnings.push(`手动绑定的角色「${asset.name}」没有图片`)
        return
      }
      characterCandidates.push({
        asset,
        image,
        source: `手动${phaseLabelSuffix(picked.phase)}`,
        manual: true,
        order: index,
        rank: rankOfAsset(asset)
      })
    })
    const manualCharacterNames = new Set(manualCharacters.flatMap((a) => [a.name, ...a.aliases]))
    // 角色表里的别名也要参与说话人匹配（例如 character 表里 张菊兰 aliases=['兰姐']，而资产表里只有 张菊兰）
    const aliasGroupOf = new Map<string, Set<string>>()
    for (const row of characterRows) {
      const names = [row.name, ...parseAliases(row.aliases)].map((n) => n.trim()).filter(Boolean)
      const group = new Set(names)
      for (const n of names) aliasGroupOf.set(n, group)
    }
    const speakers = [...new Set(shots.map((s) => (s.speaker ?? '').trim()).filter((s) => s && !SKIP_SPEAKERS.has(s)))]
    if (speakers.length > 0) {
      const characterAssets = assets.filter((a) => a.kind === 'character')
      const resolved = speakers
        .map((speaker, index) => {
          const group = aliasGroupOf.get(speaker)
          const rows = characterAssets.filter(
            (a) =>
              a.name === speaker ||
              a.aliases.includes(speaker) ||
              (group ? group.has(a.name) || a.aliases.some((al) => group.has(al)) : false)
          )
          let entry = latestEntry(rows)
          if (!entry) {
            const byCall = matchCharacterAssetByCallName(characterAssets, speaker)
            if (byCall) entry = latestEntry([byCall])
          }
          const matchedName = entry?.asset.name ?? rows.find((a) => a.name === speaker)?.name ?? rows[0]?.name
          const rank =
            IMPORTANCE_RANK[importance.get(speaker) ?? ''] ??
            (matchedName ? IMPORTANCE_RANK[importance.get(matchedName) ?? ''] : undefined) ??
            3
          return { entry, index, rank }
        })
        .filter((x): x is { entry: ImageEntry; index: number; rank: number } => x.entry !== null)
      for (const { entry, index, rank } of resolved) {
        if (manualCharacterNames.has(entry.asset.name)) continue
        if (characterCandidates.some((c) => c.asset.id === entry.asset.id)) continue
        const picked = phasePickFor(entry.asset, `角色「${entry.asset.name}」`)
        characterCandidates.push({
          asset: entry.asset,
          image: picked.image ?? entry.image,
          source: `角色:${entry.asset.name}${phaseLabelSuffix(picked.phase)}`,
          manual: false,
          order: index,
          rank
        })
      }
    }
    // c. 画面文字里点到、但 cast/speaker 都没写的角色也要带参考图：
    // 例如镜头写「赵建飞撑伞走近」，cast 为空时只靠 speaker 会漏人，模型就会换脸。
    const mentionText = shots.map((s) => `${s.visual ?? ''} ${s.line ?? ''}`).join('\n')
    const includedNames = new Set(
      characterCandidates.flatMap((c) => [c.asset.name, ...c.asset.aliases])
    )
    if (mentionText.trim()) {
      const characterAssets = assets.filter((a) => a.kind === 'character')
      const extraMentionNames = new Map<string, string[]>()
      for (const row of characterRows) {
        const direct = characterAssets.find(
          (a) => a.name === row.name || a.aliases.includes(row.name) || parseAliases(row.aliases).includes(a.name)
        )
        const target = direct ?? matchCharacterAssetByCallName(characterAssets, row.name)
        if (!target) continue
        const list = extraMentionNames.get(target.id) ?? []
        list.push(row.name, ...parseAliases(row.aliases))
        extraMentionNames.set(target.id, list)
      }
      let mentionOrder = characterCandidates.length
      for (const asset of characterAssets) {
        const names = [...new Set([asset.name, ...asset.aliases, ...(extraMentionNames.get(asset.id) ?? [])])].filter(Boolean)
        if (!names.some((n) => mentionText.includes(n))) continue
        if (characterCandidates.some((c) => c.asset.id === asset.id) || names.some((n) => includedNames.has(n))) continue
        const picked = phasePickFor(asset, `角色「${asset.name}」`)
        const image = picked.image ?? latest(asset)
        if (!image) {
          warnings.push(`画面提到的角色「${asset.name}」没有图片，未加入参考图`)
          continue
        }
        for (const n of names) includedNames.add(n)
        characterCandidates.push({
          asset,
          image,
          source: `角色:${asset.name}${phaseLabelSuffix(picked.phase)}`,
          manual: false,
          order: mentionOrder++,
          rank: rankOfAsset(asset)
        })
      }
    }
    characterCandidates.sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.manual) - Number(a.manual) ||
        a.order - b.order ||
        a.asset.name.localeCompare(b.asset.name, 'zh-Hans-CN')
    )
    const droppedCharacters: string[] = []
    for (const candidate of characterCandidates) {
      if (!add(candidate.asset, candidate.image, candidate.source, candidate.manual)) {
        droppedCharacters.push(candidate.asset.name)
      }
    }
    if (droppedCharacters.length > 0) {
      warnings.push(
        `参考图超过 ${capability.maxImages} 张上限，已截断 ${droppedCharacters.length} 张角色图（${droppedCharacters.join('、')}）`
      )
    }

    // c. 道具：手动道具先，其后按提示词与分镜镜头文本首次出现位置（首次渲染时尚未生成 prompt_rev，不能只搜 prompt）
    const manualPropNames = new Set(manualProps.flatMap((a) => [a.name, ...a.aliases]))
    for (const asset of manualProps) {
      const image = latest(asset)
      if (!image) {
        warnings.push(`手动绑定的道具「${asset.name}」没有图片`)
        continue
      }
      if (!add(asset, image, '手动', true)) warnings.push(`道具「${asset.name}」因参考图已满 ${capability.maxImages} 张被丢弃`)
    }
    const propSearchText = segmentText.trim()
    if (propSearchText) {
      const propAssets = assets.filter((a) => a.kind === 'prop')
      const names = [...new Set(propAssets.map((a) => a.name))]
      const picked: { name: string; at: number; entry: ImageEntry }[] = []
      for (const name of names) {
        if (manualPropNames.has(name)) continue
        const groupRows = propAssets.filter((a) => a.name === name)
        const entry = latestEntry(groupRows)
        if (!entry) continue
        const needles = [name, ...groupRows.flatMap((a) => a.aliases)].filter(Boolean)
        let bestAt = -1
        for (const needle of needles) {
          const idx = propSearchText.indexOf(needle)
          if (idx >= 0 && (bestAt < 0 || idx < bestAt)) bestAt = idx
        }
        if (bestAt < 0) continue
        picked.push({ name, at: bestAt, entry })
      }
      picked.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name, 'zh-Hans-CN'))
      for (const item of picked) {
        if (!add(item.entry.asset, item.entry.image, `道具:${item.entry.asset.name}`, false)) {
          warnings.push(`道具「${item.entry.asset.name}」因参考图已满 ${capability.maxImages} 张被丢弃`)
        }
      }
    }

    if (refs.length === 0) warnings.push('本段还没有可用参考图')
    for (const ref of refs) {
      if (!ref.exists) warnings.push(`@图片${ref.order} 缺图：${ref.name}`)
    }
    const ordered = refs.map((ref, i) => ({ ...ref, order: i + 1 }))
    return {
      refs: ordered,
      warnings,
      ...(sceneRes.blocking ? { blocking: sceneRes.blocking } : {}),
      capability,
      refOverride: []
    }
    }
  }

  return {
    list({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const rows = db.prepare('SELECT * FROM asset ORDER BY kind, name').all() as Record<string, unknown>[]
      return rows.map(rowToInfo).filter((asset) => !isLegacyVideoGeneratedAsset(asset.kind, asset.images))
    },

    upsert({ projectPath, kind, name, filePath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!name.trim()) throw appError('validate', 'VALIDATION', '资产名不能为空')
      if (filePath && !existsSync(filePath)) throw appError('validate', 'NOT_FOUND', `文件不存在：${filePath}`)

      const existing = db
        .prepare('SELECT * FROM asset WHERE project_id = ? AND kind = ? AND name = ?')
        .get(projectId(db), kind, name.trim()) as Record<string, unknown> | undefined
      const images: AssetImage[] = existing?.['images'] ? (JSON.parse(String(existing['images'])) as AssetImage[]) : []

      if (filePath) {
        const dir = join(projectPath, '资产', kind)
        mkdirSync(dir, { recursive: true })
        const sha = sha256File(filePath)
        const target = join(dir, `${name.trim()}-${sha.slice(0, 8)}${extname(filePath) || '.png'}`)
        copyFileSync(filePath, target)
        images.push({
          path: target.slice(projectPath.length + 1).replace(/\\/g, '/'),
          sha256: sha,
          bytes: statSync(target).size
        })
      }

      const id = existing ? String(existing['id']) : randomUUID()
      if (existing) {
        db.prepare('UPDATE asset SET images = ?, status = ? WHERE id = ?').run(
          JSON.stringify(images),
          images.length ? 'ready' : 'missing',
          id
        )
      } else {
        db.prepare(
          'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(
          id,
          projectId(db),
          kind,
          name.trim(),
          JSON.stringify([]),
          JSON.stringify(images),
          JSON.stringify({}),
          images.length ? 'ready' : 'missing'
        )
      }
      return {
        id,
        kind,
        name: name.trim(),
        status: images.length ? 'ready' : 'missing',
        images,
        features: parseAssetFeatures(existing?.['features'])
      }
    },

    setPrompt({ projectPath, assetId, prompt }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM asset WHERE id = ?').get(assetId) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到资产')
      const features = { ...parseAssetFeatures(row['features']), prompt, promptEdited: true }
      db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(JSON.stringify(features), assetId)
      return rowToInfo({ ...row, features: JSON.stringify(features) })
    },

    removeImage({ projectPath, assetId, path }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM asset WHERE id = ?').get(assetId) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到资产')
      const images = row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : []
      const index = images.findIndex((item) => item.path === path)
      if (index < 0) throw appError('validate', 'NOT_FOUND', '该资产里没有这张图')
      const removed = images.splice(index, 1)[0]
      // 软移除：只摘掉登记项，磁盘文件不动（用户可能只是不想要这一版，文件还能手工找回）
      const status = images.length ? 'ready' : 'missing'
      const features = { ...parseAssetFeatures(row['features']) }
      dropPhaseImageRef(features, path)
      db.prepare('UPDATE asset SET images = ?, features = ?, status = ? WHERE id = ?').run(
        JSON.stringify(images),
        JSON.stringify(features),
        status,
        assetId
      )
      return {
        assetId,
        images,
        status,
        ...(removed ? { image: removed } : {}),
        message: `已从资产移除，磁盘文件仍保留：${path}`
      }
    },

    setMainImage({ projectPath, assetId, path }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM asset WHERE id = ?').get(assetId) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到资产')
      const images = row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : []
      const target = images.find((item) => item.path === path)
      if (!target) throw appError('validate', 'NOT_FOUND', '该资产里没有这张图')
      markMainImage(images, path)
      const status = images.length ? 'ready' : 'missing'
      db.prepare('UPDATE asset SET images = ?, status = ? WHERE id = ?').run(JSON.stringify(images), status, assetId)
      return {
        assetId,
        images,
        status,
        image: target,
        message: '已把这张图设为「标准图」（其余图不再是标准图）'
      }
    },

    uploadImage({ projectPath, assetId, sourcePath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM asset WHERE id = ?').get(assetId) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到资产')
      if (!existsSync(sourcePath)) throw appError('validate', 'NOT_FOUND', `文件不存在：${sourcePath}`)
      const ext = (extname(sourcePath) || '.png').toLowerCase()
      if (!UPLOAD_IMAGE_EXTS.has(ext)) {
        throw appError('validate', 'VALIDATION', '只支持 png/jpg/jpeg/webp 图片')
      }
      const kind = String(row['kind'])
      const name = String(row['name'])
      const images = row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : []
      const sha = sha256File(sourcePath)
      // 同一张图重复上传不新增文件：直接把它设为标准图，避免资产里堆同 sha 的副本
      const sameHash = images.find((item) => item.sha256 === sha)
      if (sameHash) {
        markMainImage(images, sameHash.path)
        db.prepare('UPDATE asset SET images = ?, status = ? WHERE id = ?').run(JSON.stringify(images), 'ready', assetId)
        return {
          assetId,
          images,
          status: 'ready',
          image: sameHash,
          message: `这张图已经在资产里，已设为标准图：${sameHash.path}`
        }
      }

      const dir = join(projectPath, '资产', '上传')
      mkdirSync(dir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
      const stem = `${kind}-${safeFileStem(name)}-${stamp}`
      let target = join(dir, `${stem}${ext}`)
      for (let seq = 2; existsSync(target); seq++) target = join(dir, `${stem}-${seq}${ext}`)
      copyFileSync(sourcePath, target)
      const rel = target.slice(projectPath.length + 1).replace(/\\/g, '/')
      const entry: AssetImage = { path: rel, sha256: sha, bytes: statSync(target).size, viewRole: 'main' }
      images.push(entry)
      markMainImage(images, entry.path)
      db.prepare('UPDATE asset SET images = ?, status = ? WHERE id = ?').run(JSON.stringify(images), 'ready', assetId)
      return {
        assetId,
        images,
        status: 'ready',
        image: entry,
        message: `已上传并设为标准图：${rel}（源文件 ${basename(sourcePath)}）`
      }
    },

    bind({ projectPath, segmentNo, episodeId, assetIds }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      for (const id of assetIds) {
        if (!db.prepare('SELECT id FROM asset WHERE id = ?').get(id)) {
          throw appError('validate', 'NOT_FOUND', `找不到资产：${id}`)
        }
      }
      db.prepare('UPDATE segment SET "cast" = ? WHERE id = ?').run(JSON.stringify(assetIds), ref.id)
      return { segmentNo, cast: assetIds }
    },

    setRefOverride({ projectPath, segmentNo, episodeId, refs }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const byId = new Map(assetsOf(db).map((asset) => [asset.id, asset]))
      const seen = new Set<string>()
      const clean: SegmentRefOverrideItem[] = []
      for (const item of refs) {
        const asset = byId.get(item.assetId)
        if (!asset) throw appError('validate', 'NOT_FOUND', `找不到资产：${item.name || item.assetId}`)
        if (asset.kind === 'generated') throw appError('validate', 'VALIDATION', `生成图不能作为参考图：${asset.name}`)
        const image = asset.images.find((entry) => entry.path === item.path)
        if (!image) throw appError('validate', 'NOT_FOUND', `资产「${asset.name}」里没有这张图：${item.path}`)
        if (seen.has(image.path)) continue
        seen.add(image.path)
        // phaseId 只保留资产阶段树里真实存在的阶段，避免坏引用进库
        const phaseIds = new Set(readAssetPhases(asset.features).map((phase) => phase.id))
        const phaseId = item.phaseId && phaseIds.has(item.phaseId) ? item.phaseId : image.phaseId && phaseIds.has(image.phaseId) ? image.phaseId : null
        clean.push({
          assetId: asset.id,
          name: asset.name,
          path: image.path,
          ...(phaseId ? { phaseId } : {})
        })
      }
      // 空列表 = 恢复自动，与 clearRefOverride 同语义
      db.prepare('UPDATE segment SET ref_override = ? WHERE id = ?').run(
        clean.length > 0 ? JSON.stringify(clean) : null,
        ref.id
      )
      return { segmentNo, refs: clean }
    },

    clearRefOverride({ projectPath, segmentNo, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const ref = resolveSegmentRef(db, segmentNo, episodeId)
      if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      db.prepare('UPDATE segment SET ref_override = NULL WHERE id = ?').run(ref.id)
      return { segmentNo, refs: [] }
    },

    manifest({ projectPath, segmentNo, episodeId, profileId, phaseHints }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      return resolveManifest(db, projectPath, segmentNo, profileId, episodeId, phaseHints)
    },

    consistency({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db
        .prepare('SELECT structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid DESC LIMIT 1')
        .get() as { structured: string } | undefined
      const extraction = row ? ScriptStructuredSchema.parse(JSON.parse(row.structured)).extraction : undefined
      const assets = this.list({ projectPath })
      const issues: { level: string; code: string; message: string }[] = []
      const byName = new Map(assets.map((a) => [a.name, a]))
      for (const c of extraction?.characters ?? []) {
        if (!byName.has(c.name)) {
          issues.push({ level: 'warn', code: 'ASSET_MISSING', message: `角色「${c.name}」没有对应资产` })
        }
      }
      for (const s of extraction?.scenes ?? []) {
        if (!byName.has(s.name)) {
          issues.push({ level: 'warn', code: 'ASSET_MISSING', message: `场景「${s.name}」没有对应资产` })
        }
      }
      const names = new Set([...(extraction?.characters ?? []).map((c) => c.name), ...(extraction?.scenes ?? []).map((s) => s.name)])
      for (const a of assets) {
        if (a.kind !== 'generated' && !names.has(a.name)) {
          issues.push({ level: 'info', code: 'ASSET_UNUSED', message: `资产「${a.name}」不在角色/场景表里` })
        }
      }
      return { issues }
    },

    gap({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const segs = db.prepare('SELECT no, episode_id FROM segment ORDER BY no').all() as {
        no: number
        episode_id: string | null
      }[]
      const gaps: { segmentNo: number; reason: string }[] = []
      for (const s of segs) {
        // 按段自己的集解析，跨集同号段才不会串参考图
        const { refs } = resolveManifest(db, projectPath, s.no, undefined, s.episode_id ?? undefined)
        if (refs.length === 0) {
          gaps.push({ segmentNo: s.no, reason: '本段还没有可用参考图' })
          continue
        }
        for (const ref of refs) {
          if (!ref.exists) gaps.push({ segmentNo: s.no, reason: `参考图缺文件：${ref.name}` })
        }
      }
      return gaps
    }
  }
}
