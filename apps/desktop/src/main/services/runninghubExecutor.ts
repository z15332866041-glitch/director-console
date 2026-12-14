import { nativeImage, net } from 'electron'
import { spawnSync } from 'node:child_process'
import { createHash, randomInt, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { NodeInfo, RunningHubClient, RunningHubInstanceType } from '@dc/adapters'
import type { GenerationExecutor } from './generationService'
import { log } from '../log/logger'
import { generationDuration } from './generationDuration'
import { currentProjectId, resolveEpisode, resolveSegmentRef } from './episodeService'
import { generationShotVideoFile, generationVideoFile } from './generationPaths'
import { boardEnabledShotIds, planShotTiming, shotsOfSegment } from './segmentShots'
import { probeWorkflowSlots } from './workflowProbe'
import type { WorkflowSlot } from './workflowProbe'

export interface UploadCacheEntry {
  fileName: string
  cachedAt: number
}

export type ImageUploadOptimizer = (
  bytes: Buffer,
  fileName: string
) => { bytes: Buffer; fileName: string; compressed: boolean }

export type AudioUploadTrimmer = (
  absPath: string,
  maxSec: number
) => { bytes: Buffer; fileName: string; trimmed: boolean } | null

export interface ExecutorDeps {
  getDb: (path: string) => DatabaseSync | null
  client: RunningHubClient
  download?: (url: string) => Promise<Buffer>
  onUsage?: (info: {
    projectPath: string
    taskId: string
    segmentNo: number
    /** 任务归属的集；无集上下文（旧行）时为 null */
    episodeId: string | null
    elapsedMs: number
    costCoins?: number
    durationSec?: number
  }) => void
  silencePath?: string
  /** RunningHub 算力档位：default=24G / plus=48G / ultra=96G */
  instanceType?: RunningHubInstanceType
  /** 按实际素材数量动态开闭图/音槽位（需 API 格式工作流图） */
  dynamicPruneUnusedSlots?: boolean
  /** 跨任务复用的素材上传缓存（按内容 SHA-256 命中，默认 30 分钟 TTL） */
  uploadCache?: Map<string, UploadCacheEntry>
  /** 上传缓存命名空间（含服务商/网关/Key 指纹，换账号不串缓存） */
  uploadCacheNamespace?: string
  /** 上传前温和压缩大图 + 16px 网格对齐钩子 */
  optimizeImage?: ImageUploadOptimizer
  /** 多人音色上传前按预算（如主角 10s + 配角 5s）裁剪钩子，不动本地原文件 */
  trimAudio?: AudioUploadTrimmer
  /** ffmpeg 可执行路径（供默认音频裁剪使用） */
  ffmpegPath?: string
}

interface ComfyApiNode {
  class_type?: string
  inputs?: Record<string, unknown>
  _meta?: { title?: string }
}

const API_GRAPH_CACHE_TTL_MS = 5 * 60_000
const apiGraphCache = new Map<string, { graph: Record<string, ComfyApiNode>; fetchedAt: number }>()

const UPLOAD_CACHE_TTL_MS = 30 * 60_000
const IMAGE_COMPRESS_MIN_BYTES = 800 * 1024
const IMAGE_MAX_LONG_EDGE = 1920
const IMAGE_JPEG_QUALITY = 93
const IMAGE_MIN_SAVING_RATIO = 0.78
const RASTER_IMAGE_EXT_RE = /^\.(png|jpe?g|webp|bmp)$/i

/** 把参考图宽高先限在 maxLongEdge 内，再等比对齐到 16 像素倍数（防止 ComfyUI VAE 奇数尺寸报错）。 */
export function alignDimensionsTo16(
  width: number,
  height: number,
  maxLongEdge = IMAGE_MAX_LONG_EDGE
): { width: number; height: number; changed: boolean } {
  const longEdge = Math.max(width, height)
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1
  const alignedW = Math.max(16, Math.round((width * scale) / 16) * 16)
  const alignedH = Math.max(16, Math.round((height * scale) / 16) * 16)
  return { width: alignedW, height: alignedH, changed: alignedW !== width || alignedH !== height }
}

/**
 * 温和图片上传优化 + 16 像素网格对齐（绝不动本地原图）：
 * - ComfyUI MiniMax-H3 VAE 对奇数或非 16 倍数宽高（如 2047×1152、1330×1773）会在多图拼接时触发
 *   `The size of tensor a (...) must match the size of tensor b (...)` 崩溃，因此**无论体积大小**，
 *   只要宽或高不是 16 的倍数，上传前自动高质量等比微调到最近的 16 倍数；
 * - 长边超过 1920px 时等比缩放到 1920px 以内并对齐 16 的倍数；
 * - 大于 800KB 的图片转成 JPEG quality=93（视觉近无损），仅当体积缩小 ≥ 22%（或尺寸已对齐）时采用。
 */
export function defaultOptimizeImageForUpload(
  bytes: Buffer,
  fileName: string
): { bytes: Buffer; fileName: string; compressed: boolean } {
  const ext = extname(fileName)
  if (!RASTER_IMAGE_EXT_RE.test(ext)) return { bytes, fileName, compressed: false }
  try {
    if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') {
      return { bytes, fileName, compressed: false }
    }
    let img = nativeImage.createFromBuffer(bytes)
    if (img.isEmpty()) return { bytes, fileName, compressed: false }
    const size = img.getSize()
    if (size.width <= 0 || size.height <= 0) return { bytes, fileName, compressed: false }

    const aligned = alignDimensionsTo16(size.width, size.height, IMAGE_MAX_LONG_EDGE)
    const needsResize = aligned.changed

    if (!needsResize && bytes.length <= IMAGE_COMPRESS_MIN_BYTES) {
      return { bytes, fileName, compressed: false }
    }

    if (needsResize) {
      img = img.resize({
        width: aligned.width,
        height: aligned.height,
        quality: 'best'
      })
    }

    if (bytes.length > IMAGE_COMPRESS_MIN_BYTES) {
      const jpeg = img.toJPEG(IMAGE_JPEG_QUALITY)
      if (jpeg.length > 0 && (needsResize || jpeg.length < bytes.length * IMAGE_MIN_SAVING_RATIO)) {
        const nextName = ext ? `${fileName.slice(0, -ext.length)}.jpg` : `${fileName}.jpg`
        return { bytes: jpeg, fileName: nextName, compressed: true }
      }
    }

    if (needsResize) {
      const isPng = ext.toLowerCase() === '.png'
      const out = isPng ? img.toPNG() : img.toJPEG(IMAGE_JPEG_QUALITY)
      if (out.length > 0) {
        const nextName = isPng ? fileName : ext ? `${fileName.slice(0, -ext.length)}.jpg` : `${fileName}.jpg`
        return { bytes: out, fileName: nextName, compressed: true }
      }
    }
  } catch {
    /* 纯 Node 环境或解码异常时原样上传原图 */
  }
  return { bytes, fileName, compressed: false }
}

function extractApiGraph(raw: string | null | undefined): Record<string, ComfyApiNode> | null {
  if (!raw || !raw.trim()) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  // UI 导出格式顶层是 { nodes: [...] }，不能直接当 API workflow 提交
  if (Array.isArray((parsed as { nodes?: unknown }).nodes)) return null
  const graph: Record<string, ComfyApiNode> = {}
  for (const [id, val] of Object.entries(parsed as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue
    const node = val as ComfyApiNode
    if (typeof node.class_type !== 'string' || !node.class_type.trim()) continue
    graph[id] = node
  }
  return Object.keys(graph).length > 0 ? graph : null
}

function coerceFieldValue(existing: unknown, fieldValue: string): unknown {
  if (typeof existing === 'number') {
    const n = Number(fieldValue)
    if (Number.isFinite(n)) return n
  }
  if (typeof existing === 'boolean') {
    const lower = fieldValue.trim().toLowerCase()
    if (lower === 'true' || lower === '1') return true
    if (lower === 'false' || lower === '0') return false
  }
  return fieldValue
}

function resolveFfmpegBin(explicit?: string): string {
  const candidates = [
    explicit,
    process.env['DC_FFMPEG'],
    'D:\\work\\tools\\ffmpeg\\bin\\ffmpeg.exe',
    typeof process.resourcesPath === 'string' ? join(process.resourcesPath, 'ffmpeg', 'ffmpeg.exe') : ''
  ].filter((p): p is string => Boolean(p && p.trim()))
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  return 'ffmpeg'
}

/**
 * 上传前按分配时长（如多人对白主角 10s + 配角 5s）裁剪参考音频，绝不动本地原文件。
 * 若环境无 ffmpeg 或裁剪失败，返回 null，上层回退上传原文件。
 */
export function defaultTrimAudioForUpload(
  absPath: string,
  maxSec: number,
  ffmpegPath?: string
): { bytes: Buffer; fileName: string; trimmed: boolean } | null {
  if (!Number.isFinite(maxSec) || maxSec <= 0 || !existsSync(absPath)) return null
  try {
    const bin = resolveFfmpegBin(ffmpegPath)
    const res = spawnSync(
      bin,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        absPath,
        '-t',
        String(Number(maxSec.toFixed(2))),
        '-c:a',
        'libmp3lame',
        '-q:a',
        '2',
        '-f',
        'mp3',
        'pipe:1'
      ],
      { windowsHide: true, timeout: 20_000, maxBuffer: 32 * 1024 * 1024 }
    )
    if (res.status === 0 && res.stdout && res.stdout.length > 1024) {
      const base = basename(absPath, extname(absPath))
      return {
        bytes: Buffer.from(res.stdout),
        fileName: `${base}-trim${Math.round(maxSec)}s.mp3`,
        trimmed: true
      }
    }
  } catch {
    /* ffmpeg 不可用时回退原音频 */
  }
  return null
}

/**
 * 基于 ComfyUI API 图注入本次任务的全部参数，并按实际素材数量动态「开/关」图槽与音槽：
 * - 多于模板已开放的图/音接口时（例如工作流只连了 4 张图，本段实际有 6 张参考图），自动新建 LoadImage/LoadAudio 节点并把 `ref_images.ref_image_N` / `ref_audios.ref_audio_N` 接口打开连到 MiniMaxH3 主节点；
 * - 少于模板槽位时，自动裁掉未使用的空图槽/空音槽及其连线，避免云端残留 example.png 浪费显存或触发张量尺寸报错。
 */
export function buildPrunedWorkflowGraph(input: {
  baseGraph: Record<string, ComfyApiNode>
  nodeInfoList: NodeInfo[]
  imageSlotNodeIds: string[]
  audioSlotNodeIds: string[]
  usedImageCount: number
  usedAudioCount: number
  /** 当实际参考图数量超过工作流原有 LoadImage 节点数时，传入全部已上传的云端图文件名，用于动态新建节点并打开接口 */
  uploadedImageNames?: string[]
  /** 当实际参考音数量超过工作流原有 LoadAudio 节点数时，传入全部已上传的云端音文件名，用于动态新建节点并打开接口 */
  uploadedAudioNames?: string[]
}): {
  workflowJson: string
  prunedImageNodeIds: string[]
  prunedAudioNodeIds: string[]
  openedImageNodeIds: string[]
  openedAudioNodeIds: string[]
} {
  const graph = structuredClone(input.baseGraph)
  const overriddenNodes = new Set<string>()
  const overriddenFields = new Set<string>()

  for (const item of input.nodeInfoList) {
    const node = graph[item.nodeId]
    if (!node) continue
    if (!node.inputs || typeof node.inputs !== 'object') node.inputs = {}
    node.inputs[item.fieldName] = coerceFieldValue(node.inputs[item.fieldName], item.fieldValue)
    overriddenNodes.add(item.nodeId)
    overriddenFields.add(`${item.nodeId}\u0000${item.fieldName}`)
  }

  // 直接发 workflow JSON 时，若种子未被显式覆盖则自动随机化，防止重跑出同帧画面
  for (const [nid, node] of Object.entries(graph)) {
    const cls = String(node.class_type ?? '')
    if (!node.inputs || typeof node.inputs !== 'object') continue
    if (/RandomNoise/i.test(cls) && 'noise_seed' in node.inputs && !overriddenFields.has(`${nid}\u0000noise_seed`)) {
      node.inputs['noise_seed'] = randomInt(100_000_000_000, 999_999_999_999)
    } else if (/KSampler/i.test(cls) && 'seed' in node.inputs && !overriddenFields.has(`${nid}\u0000seed`)) {
      node.inputs['seed'] = randomInt(100_000_000_000, 999_999_999_999)
    }
  }

  let maxNumericId = 100
  for (const key of Object.keys(graph)) {
    const n = Number(key)
    if (Number.isInteger(n) && n >= maxNumericId) maxNumericId = n
  }
  const allocNodeId = (): string => {
    maxNumericId += 1
    while (graph[String(maxNumericId)]) maxNumericId += 1
    return String(maxNumericId)
  }

  // 必须精准定位接收 ref_images / ref_audios 的主视频节点，绝不能误匹配 MiniMaxH3SigmaShift 等前缀相同的辅助节点
  const h3Node =
    Object.values(graph).find(
      (n) =>
        n.inputs &&
        typeof n.inputs === 'object' &&
        Object.keys(n.inputs).some((k) => /^ref_(?:images|audios)\./i.test(k))
    ) ??
    Object.values(graph).find((n) =>
      /MiniMaxH3ReferenceToVideo|ReferenceToVideo/i.test(String(n.class_type ?? ''))
    )

  const usedImageIds = new Set(input.imageSlotNodeIds.slice(0, input.usedImageCount))
  const usedAudioIds = new Set(input.audioSlotNodeIds.slice(0, input.usedAudioCount))
  const openedImageNodeIds: string[] = []
  const openedAudioNodeIds: string[] = []

  // 动态打开参考图接口（补连未连线的已有槽位 + 超出原模板槽位数时新建 LoadImage 节点）
  if (h3Node?.inputs && input.usedImageCount > 0) {
    for (let idx = 0; idx < input.usedImageCount; idx++) {
      const existingNid = input.imageSlotNodeIds[idx]
      if (existingNid && graph[existingNid]) {
        const key = `ref_images.ref_image_${idx}`
        if (!Array.isArray(h3Node.inputs[key]) || String(h3Node.inputs[key][0]) !== existingNid) {
          h3Node.inputs[key] = [existingNid, 0]
          openedImageNodeIds.push(existingNid)
        }
      } else {
        const uploadedName = input.uploadedImageNames?.[idx]
        if (uploadedName) {
          const newId = allocNodeId()
          graph[newId] = {
            class_type: 'LoadImage',
            inputs: { image: uploadedName },
            _meta: { title: `加载图像 ${idx + 1}` }
          }
          h3Node.inputs[`ref_images.ref_image_${idx}`] = [newId, 0]
          usedImageIds.add(newId)
          openedImageNodeIds.push(newId)
        }
      }
    }
  }

  const prunedImageNodeIds: string[] = []
  for (const nid of input.imageSlotNodeIds) {
    if (!usedImageIds.has(nid) && graph[nid]) prunedImageNodeIds.push(nid)
  }

  const prunedAudioNodeIds: string[] = []
  for (const nid of input.audioSlotNodeIds) {
    if (!usedAudioIds.has(nid) && graph[nid]) prunedAudioNodeIds.push(nid)
  }

  // 清理未连线且值为 None/空的残留 LoadAudio 节点
  for (const [nid, node] of Object.entries(graph)) {
    if (overriddenNodes.has(nid) || usedAudioIds.has(nid) || prunedAudioNodeIds.includes(nid)) continue
    if (/loadaudio|load_audio/i.test(String(node.class_type ?? ''))) {
      const val = String(node.inputs?.['audio'] ?? '').trim()
      if (!val || val.toLowerCase() === 'none') prunedAudioNodeIds.push(nid)
    }
  }

  // 动态打开参考音接口（支持多音色：主角 10s + 配角 5s，补连 ref_audio_1 / 新建 LoadAudio）
  if (h3Node?.inputs && input.usedAudioCount > 0) {
    for (let idx = 0; idx < input.usedAudioCount; idx++) {
      const existingNid = input.audioSlotNodeIds[idx]
      if (existingNid && graph[existingNid]) {
        const key = `ref_audios.ref_audio_${idx}`
        if (!Array.isArray(h3Node.inputs[key]) || String(h3Node.inputs[key][0]) !== existingNid) {
          h3Node.inputs[key] = [existingNid, 0]
          openedAudioNodeIds.push(existingNid)
        }
      } else {
        const uploadedName = input.uploadedAudioNames?.[idx]
        if (uploadedName) {
          const newId = allocNodeId()
          graph[newId] = {
            class_type: 'LoadAudio',
            inputs: { audio: uploadedName },
            _meta: { title: `加载音频 ${idx + 1}` }
          }
          h3Node.inputs[`ref_audios.ref_audio_${idx}`] = [newId, 0]
          usedAudioIds.add(newId)
          openedAudioNodeIds.push(newId)
        }
      }
    }
  }

  const pruneSet = new Set([...prunedImageNodeIds, ...prunedAudioNodeIds])
  for (const nid of pruneSet) delete graph[nid]
  for (const node of Object.values(graph)) {
    if (!node.inputs || typeof node.inputs !== 'object') continue
    for (const [k, v] of Object.entries(node.inputs)) {
      if (Array.isArray(v) && v.length >= 1 && pruneSet.has(String(v[0]))) {
        delete node.inputs[k]
      }
    }
  }

  return {
    workflowJson: JSON.stringify(graph),
    prunedImageNodeIds,
    prunedAudioNodeIds,
    openedImageNodeIds,
    openedAudioNodeIds
  }
}

interface SlotRow {
  nodeId: string
  classType: string
  fieldName: string
  mediaType: 'text' | 'image' | 'audio' | 'duration' | 'aspect' | 'aspectWidth' | 'aspectHeight' | 'other'
  unit?: 'frames' | 'seconds'
  currentValue?: string
}

interface DurationGoal {
  contentSec: number
  requestedSec: number | null
  targetSec: number
  frames: number
  secondsValue: string
  capped: boolean
}

const DEFAULT_FPS = 24
const MAX_GENERATION_SEC = 15

interface SegmentDurationInput {
  segmentNo: number
  episodeId?: string | null
  /** 单镜头任务：直接用该镜头时长作为内容窗（前后余量仍由 generationDuration 补） */
  shotDurSec?: number | null
  /** 调用方额外排除的镜头（分镜图镜头会按 shot_board.enabled 自动排除） */
  excludeShotIds?: ReadonlySet<string>
}

/**
 * 该段这次生成要让工作流跑多长：内容窗 + 前后各 0.5s 气口（共 +1s），封顶 15s。
 * 段内已开启分镜图的镜头被剥离，内容窗按剩余镜头重算；全部剥离时返回 null（不注入）。
 * 单镜头任务直接用它自己的 dur_sec 当内容窗。
 * 旧项目没有 shot 行时，content_sec 缺失按「容器 requested_sec − 1s」回推。
 */
function resolveSegmentDuration(db: DatabaseSync, input: SegmentDurationInput): DurationGoal | null {
  const project = db.prepare('SELECT fps FROM project LIMIT 1').get() as { fps: number | null } | undefined
  const fps = Number(project?.fps) > 0 ? Number(project?.fps) : DEFAULT_FPS

  const shotDur = Number(input.shotDurSec)
  if (Number.isFinite(shotDur) && shotDur > 0) {
    const plan = generationDuration(shotDur, fps)
    if (!plan) return null
    return { contentSec: shotDur, requestedSec: null, ...plan }
  }

  const ref = resolveSegmentRef(db, input.segmentNo, input.episodeId)
  if (!ref) return null
  const projectId = currentProjectId(db) ?? ''
  const shots = shotsOfSegment(db, ref.id)
  if (shots.length > 0) {
    const excluded = new Set(boardEnabledShotIds(db, projectId))
    for (const id of input.excludeShotIds ?? []) excluded.add(id)
    const timingPlan = planShotTiming(shots, excluded)
    if (!timingPlan.timing) return null
    // 优先使用剩余镜头真实时长之和（如 13.5s → +0.5s = 14.0s / 336 帧），避免取容器上限多出 1–2s 空白尾巴诱发末尾乱码/重播
    const content = timingPlan.contentSumSec > 0 ? timingPlan.contentSumSec : timingPlan.timing.contentSec
    const plan = generationDuration(content, fps)
    if (!plan) return null
    return { contentSec: content, requestedSec: timingPlan.timing.requestedSec, ...plan }
  }

  const seg = db.prepare('SELECT content_sec, requested_sec FROM segment WHERE id = ?').get(ref.id) as
    | { content_sec: number | null; requested_sec: number | null }
    | undefined
  if (!seg) return null
  const requested = Number(seg.requested_sec)
  let content = Number(seg.content_sec)
  if (!Number.isFinite(content) || content <= 0) {
    if (!Number.isFinite(requested) || requested <= 0) return null
    content = Math.max(1, requested - 1)
  }
  const plan = generationDuration(content, fps)
  if (!plan) return null
  return {
    contentSec: content,
    requestedSec: Number.isFinite(requested) && requested > 0 ? requested : null,
    ...plan
  }
}

/**
 * 旧档案的 mapping 是旧版探测结果（没有 duration 槽）。执行前用 source_graph 补探测一次：
 * 只追加新发现的 duration 槽，已有条目（含用户手动改过的）原样保留；source_graph 为空则跳过。
 */
function ensureDurationSlots(
  db: DatabaseSync,
  profileId: string,
  slots: SlotRow[],
  sourceGraph: string | null
): SlotRow[] {
  if (slots.length === 0) return slots
  if (slots.some((s) => s.mediaType === 'duration')) return slots
  if (!sourceGraph) return slots
  let discovered: WorkflowSlot[]
  try {
    discovered = probeWorkflowSlots(sourceGraph).filter((s) => s.mediaType === 'duration')
  } catch {
    return slots
  }
  if (discovered.length === 0) return slots
  const seen = new Set(slots.map((s) => `${s.nodeId}\u0000${s.fieldName}`))
  const merged = slots.slice()
  for (const d of discovered) {
    const key = `${d.nodeId}\u0000${d.fieldName}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push({
      nodeId: d.nodeId,
      classType: d.classType,
      fieldName: d.fieldName,
      mediaType: 'duration',
      ...(d.unit ? { unit: d.unit } : {})
    })
  }
  if (merged.length === slots.length) return slots
  db.prepare('UPDATE workflow_profile SET mapping = ? WHERE id = ?').run(JSON.stringify(merged), profileId)
  log('info', '工作流档案补探测到时长槽', {
    profileId,
    added: merged.length - slots.length,
    slots: merged.filter((s) => s.mediaType === 'duration').map((s) => `${s.nodeId}.${s.fieldName}`)
  })
  return merged
}

export function createRunningHubExecutor(projectPath: string, deps: ExecutorDeps): GenerationExecutor {
  return async (task) => {
    const db = deps.getDb(projectPath)
    if (!db) return { ok: false, code: 'PROJECT_NOT_FOUND', message: '项目未打开' }
    /** 本次运行的中断判据：优先看专属 AbortSignal（不受后续 retry 改回 queued 影响），再兜底查库。 */
    const isCancelled = (): boolean =>
      Boolean(task.signal?.aborted) ||
      (db.prepare('SELECT state FROM generation WHERE id = ?').get(task.id) as { state?: string } | undefined)?.state ===
        'cancelled'
    const cancelledResult = { ok: false as const, cancelled: true, code: 'CANCELLED', message: '任务已中断，本地不再落库/记账' }
    if (isCancelled()) return cancelledResult
    const gen = db
      .prepare('SELECT workflow_profile_id FROM generation WHERE id = ?')
      .get(task.id) as { workflow_profile_id: string | null } | undefined
    // 历史行兜底：0.2.6 之前建的任务没有 workflow_profile_id，直接报错会让它永远提交不到
    // RunningHub（后台查无记录）。项目只有一个档案时照它跑，并把绑定写回，下次不用再兜。
    let profileId: string | null = gen?.workflow_profile_id ?? null
    if (!profileId) {
      const all = db.prepare('SELECT id FROM workflow_profile').all() as { id: string }[]
      if (all.length !== 1) {
        return {
          ok: false,
          code: 'VALIDATION',
          message:
            all.length === 0
              ? '本项目还没有工作流档案，无法提交到 RunningHub。请先在「生成」页导入工作流档案'
              : '任务没有绑定工作流档案（本项目有多个档案，请回到生成页选一个后重新生成）'
        }
      }
      profileId = all[0]!.id
      db.prepare('UPDATE generation SET workflow_profile_id = ? WHERE id = ?').run(profileId, task.id)
      log('warn', '历史任务缺少工作流档案，已按本项目唯一档案补绑', { taskId: task.id, profileId })
    }
    const profile = db
      .prepare('SELECT workflow_id, mapping, source_graph FROM workflow_profile WHERE id = ?')
      .get(profileId) as { workflow_id: string; mapping: string | null; source_graph: string | null } | undefined
    if (!profile) return { ok: false, code: 'NOT_FOUND', message: '工作流档案不存在' }
    const startedAt = Date.now()
    const storedSlots = profile.mapping ? (JSON.parse(profile.mapping) as SlotRow[]) : []
    // 旧档案没有 duration 槽时先补探测并写回，后续 text/image/audio 槽位逻辑不受影响
    let slots = ensureDurationSlots(db, profileId, storedSlots, profile.source_graph)
    // 旧档案没有 width/height 槽：从 source_graph 现探一次，不落库也能用
    if (!slots.some((s) => s.mediaType === 'aspectWidth' || s.mediaType === 'aspectHeight')) {
      const probed = probeWorkflowSlots(profile.source_graph ?? '').filter(
        (s) => s.mediaType === 'aspectWidth' || s.mediaType === 'aspectHeight'
      )
      if (probed.length > 0) slots = [...slots, ...probed]
    }
    const textSlots = slots.filter((s) => s.mediaType === 'text')
    const imageSlots = slots.filter((s) => s.mediaType === 'image')
    const audioSlots = slots.filter((s) => s.mediaType === 'audio')
    const durationSlots = slots.filter((s) => s.mediaType === 'duration')
    const aspectSlots = slots.filter((s) => s.mediaType === 'aspect')
    const widthSlots = slots.filter((s) => s.mediaType === 'aspectWidth')
    const heightSlots = slots.filter((s) => s.mediaType === 'aspectHeight')
    if (textSlots.length === 0) return { ok: false, code: 'VALIDATION', message: '档案没有文本槽位' }
    const audioRefs = task.audioRefs ?? []
    const needDynamicOpen = task.references.length > imageSlots.length || audioRefs.length > audioSlots.length

    // 若开启「动态裁空槽」，或本段实际参考图/参考音超过模板已开放槽位（如工作流只开了 4 张图但本段有 6 张），
    // 提前拿到 ComfyUI API 格式图，动态打开所需接口并裁掉未用的空图/空音槽。
    let apiGraphForPrune: Record<string, ComfyApiNode> | null = null
    if (deps.dynamicPruneUnusedSlots || needDynamicOpen) {
      apiGraphForPrune = extractApiGraph(profile.source_graph)
      if (!apiGraphForPrune && deps.client.getWorkflowJson) {
        const cached = apiGraphCache.get(profile.workflow_id)
        if (cached && Date.now() - cached.fetchedAt < API_GRAPH_CACHE_TTL_MS) {
          apiGraphForPrune = structuredClone(cached.graph)
        } else {
          const fetched = await deps.client.getWorkflowJson(profile.workflow_id)
          if (fetched.ok) {
            const parsed = extractApiGraph(fetched.data)
            if (parsed) {
              apiGraphCache.set(profile.workflow_id, {
                graph: structuredClone(parsed),
                fetchedAt: Date.now()
              })
              apiGraphForPrune = parsed
            }
          }
        }
      }
    }

    const canDynamicOpenH3 = Boolean(
      apiGraphForPrune &&
        Object.values(apiGraphForPrune).some((n) => /MiniMaxH3ReferenceToVideo|MiniMaxH3/i.test(String(n.class_type ?? '')))
    )
    if (audioRefs.length > 0 && audioSlots.length === 0 && !canDynamicOpenH3) {
      return { ok: false, code: 'VALIDATION', message: '档案没有音频槽位，无法注入参考音频；请换带音频节点的工作流或关闭音色' }
    }
    if (audioRefs.length > audioSlots.length && !canDynamicOpenH3) {
      return { ok: false, code: 'VALIDATION', message: `音频槽位不足：需要 ${audioRefs.length}，档案只有 ${audioSlots.length}` }
    }

    const maxDynamicImages = canDynamicOpenH3 ? Math.max(imageSlots.length, 9) : imageSlots.length
    const imageAbsPaths = task.references.slice(0, maxDynamicImages).map((ref) => (isAbsolute(ref) ? ref : join(projectPath, ref)))
    const audioFiles: string[] = []
    for (const ref of audioRefs) {
      audioFiles.push(isAbsolute(ref) ? ref : join(projectPath, ref))
    }
    // 未启用动态裁槽时，用 2s 静音占位补齐多余音槽，避免 LoadAudio 空值导致整单失败
    if (!apiGraphForPrune && audioFiles.length < audioSlots.length && deps.silencePath) {
      while (audioFiles.length < audioSlots.length) audioFiles.push(deps.silencePath)
    }

    // 并发上传 + 按文件内容 SHA-256 复用云端 fileName（30 分钟内免重复上传）+ 大图 16px 对齐压缩 + 多人音色自动按 10s/5s 裁剪
    const cache = deps.uploadCache
    const cacheNs = deps.uploadCacheNamespace ?? 'default'
    const optimizeImg = deps.optimizeImage ?? defaultOptimizeImageForUpload
    const trimAudioFn: AudioUploadTrimmer =
      deps.trimAudio ?? ((absPath, maxSec) => defaultTrimAudioForUpload(absPath, maxSec, deps.ffmpegPath))
    // 多人对话（2+ 条参考音）按「主角 10s + 配角 5s」预算在上传前自动裁剪（不动本地原文件），确保合计 ≤ 15s
    const audioTrimBudgetForIndex = (idx: number, total: number): number | null => {
      if (total >= 2) return idx === 0 ? 10 : 5
      return null
    }

    interface PreparedUpload {
      absPath: string
      kind: 'image' | 'audio'
      cacheKey: string | null
      fileName: string
      fromCache: boolean
      savedBytes: number
    }

    const uploadMediaBatch = async (
      bypassCache: boolean
    ): Promise<
      | { ok: true; imageNames: string[]; audioNames: string[]; usedCacheKeys: string[]; stats: { cacheHits: number; uploaded: number; savedKB: number; elapsedMs: number } }
      | { ok: false; code: string; message: string; retryable?: boolean }
    > => {
      const t0 = Date.now()
      const items: { absPath: string; kind: 'image' | 'audio'; trimMaxSec: number | null }[] = [
        ...imageAbsPaths.map((absPath) => ({ absPath, kind: 'image' as const, trimMaxSec: null })),
        ...audioFiles.map((absPath, idx) => ({
          absPath,
          kind: 'audio' as const,
          trimMaxSec: audioTrimBudgetForIndex(idx, audioRefs.length)
        }))
      ]
      const inFlight = new Map<string, Promise<{ ok: true; data: PreparedUpload } | { ok: false; code: string; message: string; retryable?: boolean }>>()

      const uploadOne = async (item: { absPath: string; kind: 'image' | 'audio'; trimMaxSec: number | null }): Promise<
        { ok: true; data: PreparedUpload } | { ok: false; code: string; message: string; retryable?: boolean }
      > => {
        let rawBytes: Buffer | null = null
        let cacheKey: string | null = null
        const trimTag = item.trimMaxSec ? `:trim${item.trimMaxSec}s` : ''
        try {
          rawBytes = readFileSync(item.absPath)
          const digest = createHash('sha256').update(rawBytes).digest('hex')
          cacheKey = `${cacheNs}:${item.kind}:${digest}${trimTag}`
        } catch {
          // 某些单元测试使用虚拟路径，交由 client.upload 自行处理
        }

        if (!bypassCache && cache && cacheKey) {
          const hit = cache.get(cacheKey)
          if (hit && Date.now() - hit.cachedAt < UPLOAD_CACHE_TTL_MS) {
            return {
              ok: true,
              data: { absPath: item.absPath, kind: item.kind, cacheKey, fileName: hit.fileName, fromCache: true, savedBytes: 0 }
            }
          }
          if (hit) cache.delete(cacheKey)
        }

        const dedupKey = cacheKey ?? `${item.kind}:${item.absPath}${trimTag}`
        const existing = inFlight.get(dedupKey)
        if (existing) return existing

        const job = (async (): Promise<
          { ok: true; data: PreparedUpload } | { ok: false; code: string; message: string; retryable?: boolean }
        > => {
          let savedBytes = 0
          let res: Awaited<ReturnType<RunningHubClient['upload']>>
          if (item.kind === 'image' && rawBytes && deps.client.uploadBuffer) {
            const opt = optimizeImg(rawBytes, basename(item.absPath))
            if (opt.compressed) {
              savedBytes = Math.max(0, rawBytes.length - opt.bytes.length)
              res = await deps.client.uploadBuffer(opt.bytes, opt.fileName)
            } else {
              res = await deps.client.uploadBuffer(rawBytes, basename(item.absPath))
            }
          } else if (item.kind === 'audio' && item.trimMaxSec && deps.client.uploadBuffer) {
            const trimmed = trimAudioFn(item.absPath, item.trimMaxSec)
            if (trimmed?.trimmed && trimmed.bytes.length > 0) {
              res = await deps.client.uploadBuffer(trimmed.bytes, trimmed.fileName)
            } else {
              res = await deps.client.upload(item.absPath)
            }
          } else {
            res = await deps.client.upload(item.absPath)
          }
          if (!res.ok) return { ok: false, code: res.error.code, message: res.error.message, retryable: res.error.retryable }
          if (cache && cacheKey) cache.set(cacheKey, { fileName: res.data, cachedAt: Date.now() })
          return {
            ok: true,
            data: { absPath: item.absPath, kind: item.kind, cacheKey, fileName: res.data, fromCache: false, savedBytes }
          }
        })()
        inFlight.set(dedupKey, job)
        return job
      }

      const settled = await Promise.all(items.map((item) => uploadOne(item)))
      const failed = settled.find((r): r is { ok: false; code: string; message: string; retryable?: boolean } => !r.ok)
      if (failed) return failed

      const results = settled.map((r) => (r as { ok: true; data: PreparedUpload }).data)
      const imageNames = results.slice(0, imageAbsPaths.length).map((r) => r.fileName)
      const audioNames = results.slice(imageAbsPaths.length).map((r) => r.fileName)
      const usedCacheKeys = results.filter((r) => r.fromCache && r.cacheKey).map((r) => r.cacheKey!)
      const cacheHits = results.filter((r) => r.fromCache).length
      const uploaded = results.length - cacheHits
      const savedKB = Math.round(results.reduce((acc, r) => acc + r.savedBytes, 0) / 1024)
      return {
        ok: true,
        imageNames,
        audioNames,
        usedCacheKeys,
        stats: { cacheHits, uploaded, savedKB, elapsedMs: Date.now() - t0 }
      }
    }

    const uploadedMedia = await uploadMediaBatch(false)
    if (!uploadedMedia.ok) return uploadedMedia
    let uploads = uploadedMedia.imageNames
    let audioUploads = uploadedMedia.audioNames
    log('info', 'RunningHub 素材准备完成', {
      segmentNo: task.segmentNo,
      images: uploads.length,
      audios: audioUploads.length,
      ...uploadedMedia.stats
    })

    const buildSubmitNodeInfoList = (imgNames: string[], audNames: string[]): NodeInfo[] => {
      const list: NodeInfo[] = textSlots.map((s) => ({
        nodeId: s.nodeId,
        fieldName: s.fieldName,
        fieldValue: task.prompt
      }))
      imageSlots.forEach((s, i) => {
        const name = imgNames[i]
        if (name) list.push({ nodeId: s.nodeId, fieldName: s.fieldName, fieldValue: name })
      })
      for (let i = 0; i < audNames.length; i++) {
        const slot = audioSlots[i]
        if (slot) list.push({ nodeId: slot.nodeId, fieldName: slot.fieldName, fieldValue: audNames[i]! })
      }
      return list
    }

    let nodeInfoList = buildSubmitNodeInfoList(uploads, audioUploads)

    // 时长槽：有则按段内容时长注入；没有/算不出则沿用工作流节点里写死的值，并记录原因
    const goal =
      durationSlots.length > 0
        ? resolveSegmentDuration(db, {
            segmentNo: task.segmentNo,
            episodeId: task.episodeId,
            ...(task.shot ? { shotDurSec: task.shot.durSec } : {})
          })
        : null
    let durationMeta: Record<string, unknown>
    if (durationSlots.length === 0) {
      durationMeta = { slots: 0, source: 'workflow_default', reason: 'NO_DURATION_SLOT' }
      log('warn', '工作流未暴露时长槽，使用工作流默认时长', { profileId, segmentNo: task.segmentNo })
    } else if (!goal) {
      durationMeta = { slots: durationSlots.length, source: 'workflow_default', reason: 'NO_SEGMENT_TIMING' }
      log('warn', '段缺少 content_sec/requested_sec，时长槽未注入，使用工作流默认时长', {
        profileId,
        segmentNo: task.segmentNo
      })
    } else {
      for (const slot of durationSlots) {
        nodeInfoList.push({
          nodeId: slot.nodeId,
          fieldName: slot.fieldName,
          fieldValue: slot.unit === 'seconds' ? goal.secondsValue : String(goal.frames)
        })
      }
      durationMeta = {
        slots: durationSlots.length,
        source: task.shot ? 'shot_duration' : 'segment_content',
        contentSec: goal.contentSec,
        requestedSec: goal.requestedSec,
        targetSec: goal.targetSec,
        frames: goal.frames,
        maxSec: MAX_GENERATION_SEC,
        capped: goal.capped,
        units: durationSlots.map((s) => ({ nodeId: s.nodeId, fieldName: s.fieldName, unit: s.unit ?? 'frames' }))
      }
      log('info', '按段内容时长注入生成时长', {
        segmentNo: task.segmentNo,
        targetSec: goal.targetSec,
        frames: goal.frames,
        durationSlots: durationSlots.length
      })
    }

    // 画幅：优先 width/height 数值槽（H3 这类视频节点），其次比例字符串槽；都没有就沿用工作流默认
    let aspectMeta: Record<string, unknown>
    const projectAspect =
      (db.prepare('SELECT aspect FROM project LIMIT 1').get() as { aspect: string | null } | undefined)?.aspect ?? '16:9'
    const dims = aspectDims(projectAspect)
    if (widthSlots.length > 0 || heightSlots.length > 0) {
      for (const slot of widthSlots) {
        nodeInfoList.push({ nodeId: slot.nodeId, fieldName: slot.fieldName, fieldValue: String(dims.width) })
      }
      for (const slot of heightSlots) {
        nodeInfoList.push({ nodeId: slot.nodeId, fieldName: slot.fieldName, fieldValue: String(dims.height) })
      }
      aspectMeta = { slots: widthSlots.length + heightSlots.length, source: 'project', projectAspect, ...dims }
      log('info', '按项目比例注入画幅尺寸', { projectAspect, ...dims })
    } else if (aspectSlots.length > 0) {
      for (const slot of aspectSlots) {
        nodeInfoList.push({ nodeId: slot.nodeId, fieldName: slot.fieldName, fieldValue: projectAspect })
      }
      aspectMeta = { slots: aspectSlots.length, source: 'project', projectAspect }
      log('info', '按项目比例注入画幅', { projectAspect, aspectSlots: aspectSlots.length })
    } else {
      aspectMeta = { slots: 0, source: 'workflow_default', reason: 'NO_ASPECT_SLOT', projectAspect }
      log('warn', '工作流未暴露画幅槽，沿用工作流自带比例', { profileId, projectAspect })
    }

    const buildPrunedIfNeeded = (
      list: NodeInfo[],
      imgNames: string[],
      audNames: string[]
    ): {
      workflowJson?: string
      summary?: { images: number; audios: number; openedImages: number; openedAudios: number }
    } => {
      if (!apiGraphForPrune) return {}
      const pruned = buildPrunedWorkflowGraph({
        baseGraph: apiGraphForPrune,
        nodeInfoList: list,
        imageSlotNodeIds: imageSlots.map((s) => s.nodeId),
        audioSlotNodeIds: audioSlots.map((s) => s.nodeId),
        usedImageCount: imgNames.length,
        usedAudioCount: audNames.length,
        uploadedImageNames: imgNames,
        uploadedAudioNames: audNames
      })
      const summary = {
        images: pruned.prunedImageNodeIds.length,
        audios: pruned.prunedAudioNodeIds.length,
        openedImages: pruned.openedImageNodeIds.length,
        openedAudios: pruned.openedAudioNodeIds.length
      }
      log('info', '动态调整工作流图/音接口完成', {
        workflowId: profile.workflow_id,
        usedImages: imgNames.length,
        openedImageNodeIds: pruned.openedImageNodeIds,
        prunedImageNodeIds: pruned.prunedImageNodeIds,
        usedAudios: audNames.length,
        openedAudioNodeIds: pruned.openedAudioNodeIds,
        prunedAudioNodeIds: pruned.prunedAudioNodeIds,
        instanceType: deps.instanceType ?? 'default'
      })
      return { workflowJson: pruned.workflowJson, summary }
    }

    // 保存非素材的附加槽位（时长 + 画幅），以便缓存失效重传时复用
    const baseSubmitCount =
      textSlots.length + Math.min(uploads.length, imageSlots.length) + Math.min(audioUploads.length, audioSlots.length)
    const extraNodeInfos = nodeInfoList.slice(baseSubmitCount)

    if (isCancelled()) return cancelledResult
    let { workflowJson: prunedWorkflowJson, summary: prunedSummary } = buildPrunedIfNeeded(
      nodeInfoList,
      uploads,
      audioUploads
    )

    let created = await deps.client.createTask({
      workflowId: profile.workflow_id,
      nodeInfoList,
      ...(prunedWorkflowJson ? { workflow: prunedWorkflowJson } : {}),
      ...(deps.instanceType && deps.instanceType !== 'default' ? { instanceType: deps.instanceType } : {})
    })
    // 兜底：若本次命中了上传缓存且 createTask 报错（可能是 RunningHub 清理了旧上传文件），自动清缓存并鲜活重传一次
    if (
      !created.ok &&
      uploadedMedia.usedCacheKeys.length > 0 &&
      created.error.code !== 'AUTH' &&
      created.error.code !== 'RATE_LIMIT'
    ) {
      for (const k of uploadedMedia.usedCacheKeys) cache?.delete(k)
      log('warn', '命中上传缓存的提交失败，清缓存重新上传重试', {
        segmentNo: task.segmentNo,
        code: created.error.code,
        message: created.error.message,
        evicted: uploadedMedia.usedCacheKeys.length
      })
      const freshMedia = await uploadMediaBatch(true)
      if (!freshMedia.ok) return freshMedia
      uploads = freshMedia.imageNames
      audioUploads = freshMedia.audioNames
      nodeInfoList = [...buildSubmitNodeInfoList(uploads, audioUploads), ...extraNodeInfos]
      const rebuilt = buildPrunedIfNeeded(nodeInfoList, uploads, audioUploads)
      prunedWorkflowJson = rebuilt.workflowJson
      prunedSummary = rebuilt.summary
      created = await deps.client.createTask({
        workflowId: profile.workflow_id,
        nodeInfoList,
        ...(prunedWorkflowJson ? { workflow: prunedWorkflowJson } : {}),
        ...(deps.instanceType && deps.instanceType !== 'default' ? { instanceType: deps.instanceType } : {})
      })
    }
    if (!created.ok) {
      return {
        ok: false,
        code: created.error.code,
        message: created.error.message,
        retryable: created.error.retryable,
        rawError: created.error.cause ?? created.error.message
      }
    }
    // 任务一旦提交就把平台任务号写进日志：即使后续轮询/下载崩溃，也能凭它在
    // RunningHub 后台「API 任务」里定位（API 提交的任务不出现在网页「生成记录」列表）。
    const remoteTaskId = created.data
    log('info', 'RunningHub 任务已提交', {
      remoteTaskId,
      segmentNo: task.segmentNo,
      workflowId: profile.workflow_id,
      nodeInfoCount: nodeInfoList.length,
      instanceType: deps.instanceType ?? 'default',
      ...(prunedSummary ? { pruned: prunedSummary } : {})
    })
    // 提交成功就先落库：即使后面轮询/下载把进程搞挂，任务号也不丢，能直接去后台检索
    db.prepare('UPDATE generation SET remote_task_id = ? WHERE id = ?').run(remoteTaskId, task.id)
    /** 把上游原始响应（含 taskId/code/msg/failedReason）随失败结果带回，供 generation.raw_error 落库 */
    const diag = (error: { message: string; cause?: string }): { remoteTaskId: string; rawError: string } => ({
      remoteTaskId,
      rawError: error.cause ?? error.message
    })

    const cancelRemoteOnce = (() => {
      let called = false
      return async (): Promise<void> => {
        if (called) return
        called = true
        try {
          const r = await deps.client.cancel(remoteTaskId)
          if (r.ok) {
            log('info', 'RunningHub 远程任务已取消', { remoteTaskId, segmentNo: task.segmentNo })
          } else {
            log('warn', 'RunningHub 远程任务取消失败', {
              remoteTaskId,
              segmentNo: task.segmentNo,
              code: r.error.code,
              message: r.error.message
            })
          }
        } catch (e) {
          log('warn', 'RunningHub 远程任务取消异常', {
            remoteTaskId,
            segmentNo: task.segmentNo,
            message: e instanceof Error ? e.message : String(e)
          })
        }
      }
    })()

    // 提交返回瞬间如果已被中断，立刻向 RunningHub 发 cancel，绝不继续轮询
    if (isCancelled()) {
      await cancelRemoteOnce()
      return cancelledResult
    }

    // 即时中断：绑定专属 AbortSignal（0ms 响应）+ 500ms 兜底查库，并通过 signal 真正停止 waitFor 循环避免后台泄漏轮询
    const localAbort = new AbortController()
    let pollTimer: NodeJS.Timeout | null = null
    const stopped = new Promise<null>((resolve) => {
      const triggerStop = (): void => {
        if (pollTimer) {
          clearInterval(pollTimer)
          pollTimer = null
        }
        if (!localAbort.signal.aborted) localAbort.abort()
        resolve(null)
      }
      if (isCancelled()) {
        triggerStop()
        return
      }
      task.signal?.addEventListener('abort', triggerStop, { once: true })
      pollTimer = setInterval(() => {
        if (isCancelled()) triggerStop()
      }, 500)
    })
    // H3 这类 9 图 10 节点的视频工作流，单条跑十几分钟是常态；放宽到 30 分钟。
    const done = await Promise.race([
      deps.client.waitFor(created.data, { timeoutMs: 30 * 60_000, signal: localAbort.signal }),
      stopped
    ])
    if (pollTimer) clearInterval(pollTimer)
    if (!localAbort.signal.aborted && (done === null || isCancelled())) localAbort.abort()
    if (done === null || isCancelled()) {
      await cancelRemoteOnce()
      return cancelledResult
    }
    // 已经拿到远程 taskId：无论轮询还是下载出错，绝不返回 retryable: true 让队列重新调 createTask() 扣两次钱！
    if (!done.ok) return { ok: false, code: done.error.code, message: done.error.message, retryable: false, ...diag(done.error) }
    if (done.data.status === 'failed') {
      const msg = done.data.error ?? 'RunningHub 任务失败'
      return { ok: false, code: msg === 'OOM' ? 'OOM' : 'PROVIDER_ERROR', message: msg === 'OOM' ? '显存不足（OOM），未自动降级；请减少参考图/降低分辨率/缩短时长' : msg, retryable: false, ...diag({ message: msg, cause: JSON.stringify({ taskId: remoteTaskId, code: done.data.code, msg: done.data.msg, raw: done.data.raw }) }) }
    }
    const fileUrl = done.data.fileUrl
    if (!fileUrl) return { ok: false, code: 'PROVIDER_ERROR', message: 'RunningHub 未返回文件地址', retryable: false, ...diag({ message: 'RunningHub 未返回文件地址', cause: JSON.stringify({ taskId: remoteTaskId, status: done.data.status, raw: done.data.raw }) }) }

    const download = deps.download ?? defaultDownload
    let bytes: Buffer | null = null
    let lastDownloadErr: unknown = null
    for (let dlAttempt = 1; dlAttempt <= 3; dlAttempt++) {
      if (isCancelled()) return cancelledResult
      try {
        bytes = await download(fileUrl)
        break
      } catch (e) {
        lastDownloadErr = e
        if (dlAttempt < 3) await new Promise((r) => setTimeout(r, dlAttempt * 2000))
      }
    }
    if (!bytes) {
      const msg = lastDownloadErr instanceof Error ? lastDownloadErr.message : String(lastDownloadErr)
      return {
        ok: false,
        code: 'PROVIDER_ERROR',
        message: `RunningHub 成片已生成但下载失败（平台任务号 ${remoteTaskId}，可在后台直接下载）：${msg}`,
        retryable: false,
        ...diag({ message: msg, cause: JSON.stringify({ taskId: remoteTaskId, fileUrl }) })
      }
    }
    if (isCancelled()) return cancelledResult
    const sha = createHash('sha256').update(bytes).digest('hex')
    // 按集隔离：生成/第NN集/段NN/段NN-Vx.mp4；旧行没有集号时按默认集兜底
    const episode =
      task.episodeNo !== null && task.episodeId !== null
        ? { id: task.episodeId, no: task.episodeNo }
        : resolveEpisode(db)
    const epNo = task.episodeNo ?? episode?.no ?? 1
    const rel = task.shot
      ? generationShotVideoFile(epNo, task.segmentNo, task.shot.no, task.version)
      : generationVideoFile(epNo, task.segmentNo, task.version)
    const file = join(projectPath, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)

    deps.onUsage?.({
      projectPath,
      taskId: created.data,
      segmentNo: task.segmentNo,
      episodeId: episode?.id ?? null,
      elapsedMs: Date.now() - startedAt,
      ...(typeof durationMeta['targetSec'] === 'number' ? { durationSec: durationMeta['targetSec'] as number } : {}),
      ...(typeof done.data.costCoins === 'number' ? { costCoins: done.data.costCoins } : {})
    })
    return { ok: true, file: rel, remoteTaskId }
  }
}

async function defaultDownload(url: string): Promise<Buffer> {
  const res = await net.fetch(url)
  if (!res.ok) throw new Error(`下载失败（${res.status}）`)
  return Buffer.from(await res.arrayBuffer())
}

/** 常用画幅直接给标准分辨率（H3 原生 768p 甜点，32/64 的倍数），避免算出模型没见过的尺寸 */
const ASPECT_DIMS: Record<string, { width: number; height: number }> = {
  '16:9': { width: 1344, height: 768 },
  '9:16': { width: 768, height: 1344 },
  '21:9': { width: 1680, height: 720 },
  '3:4': { width: 720, height: 960 },
  '4:3': { width: 960, height: 720 },
  '1:1': { width: 768, height: 768 }
}

/** 项目比例 → 视频宽高；未知比例按 16:9 公式兜底 */
export function aspectDims(aspect: string, baseHeight = 720): { width: number; height: number } {
  const key = (aspect ?? '').trim().replace(/：/g, ':')
  const known = ASPECT_DIMS[key]
  if (known) return known
  const m = /^(\d+)\s*:\s*(\d+)$/.exec(key)
  if (!m) return ASPECT_DIMS['16:9']!
  const ratio = Number(m[1]) / Number(m[2])
  const safe = Number.isFinite(ratio) && ratio > 0 ? ratio : 16 / 9
  const height = Math.round(baseHeight / 32) * 32
  const width = Math.min(2048, Math.max(256, Math.round((height * safe) / 32) * 32))
  return { width, height }
}
