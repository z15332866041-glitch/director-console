import { net } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { NodeInfo, RunningHubClient } from '@dc/adapters'
import type { GenerationExecutor } from './generationService'
import { log } from '../log/logger'
import { generationDuration } from './generationDuration'
import { currentProjectId, resolveEpisode, resolveSegmentRef } from './episodeService'
import { generationShotVideoFile, generationVideoFile } from './generationPaths'
import { boardEnabledShotIds, planShotTiming, shotsOfSegment } from './segmentShots'
import { probeWorkflowSlots } from './workflowProbe'
import type { WorkflowSlot } from './workflowProbe'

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
    const content = timingPlan.timing.contentSec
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
    /** 取消只停本地队列/落库；已提交到 RunningHub 的远程任务无法退款，仍会在远端跑完。 */
    const isCancelled = (): boolean =>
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
    if (audioRefs.length > 0 && audioSlots.length === 0) {
      return { ok: false, code: 'VALIDATION', message: '档案没有音频槽位，无法注入参考音频；请换带音频节点的工作流或关闭音色' }
    }
    if (audioRefs.length > audioSlots.length) {
      return { ok: false, code: 'VALIDATION', message: `音频槽位不足：需要 ${audioRefs.length}，档案只有 ${audioSlots.length}` }
    }

    const uploads: string[] = []
    for (const ref of task.references.slice(0, imageSlots.length)) {
      const abs = isAbsolute(ref) ? ref : join(projectPath, ref)
      const r = await deps.client.upload(abs)
      if (!r.ok) return { ok: false, code: r.error.code, message: r.error.message, retryable: r.error.retryable }
      uploads.push(r.data)
    }

    const nodeInfoList: NodeInfo[] = textSlots.map((s) => ({
      nodeId: s.nodeId,
      fieldName: s.fieldName,
      fieldValue: task.prompt
    }))
    imageSlots.forEach((s, i) => {
      const name = uploads[i]
      if (name) nodeInfoList.push({ nodeId: s.nodeId, fieldName: s.fieldName, fieldValue: name })
    })
    const audioFiles: string[] = []
    for (const ref of audioRefs) {
      audioFiles.push(isAbsolute(ref) ? ref : join(projectPath, ref))
    }
    // 工作流音频槽多于实际样本时，用 2s 静音占位，避免 LoadAudio 空值导致整单失败
    if (audioFiles.length < audioSlots.length && deps.silencePath) {
      while (audioFiles.length < audioSlots.length) audioFiles.push(deps.silencePath)
    }
    for (let i = 0; i < audioFiles.length; i++) {
      const slot = audioSlots[i]!
      const up = await deps.client.upload(audioFiles[i]!)
      if (!up.ok) return { ok: false, code: up.error.code, message: up.error.message, retryable: up.error.retryable }
      nodeInfoList.push({ nodeId: slot.nodeId, fieldName: slot.fieldName, fieldValue: up.data })
    }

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

    if (isCancelled()) return cancelledResult
    const created = await deps.client.createTask({ workflowId: profile.workflow_id, nodeInfoList })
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
      nodeInfoCount: nodeInfoList.length
    })
    // 提交成功就先落库：即使后面轮询/下载把进程搞挂，任务号也不丢，能直接去后台检索
    db.prepare('UPDATE generation SET remote_task_id = ? WHERE id = ?').run(remoteTaskId, task.id)
    /** 把上游原始响应（含 taskId/code/msg/failedReason）随失败结果带回，供 generation.raw_error 落库 */
    const diag = (error: { message: string; cause?: string }): { remoteTaskId: string; rawError: string } => ({
      remoteTaskId,
      rawError: error.cause ?? error.message
    })

    // 等待期间每 2s 查一次取消标记：中断时调用 RunningHub cancel，取消成功不扣费
    let pollTimer: NodeJS.Timeout | null = null
    const stopped = new Promise<null>((resolve) => {
      pollTimer = setInterval(() => {
        if (isCancelled()) {
          if (pollTimer) clearInterval(pollTimer)
          resolve(null)
        }
      }, 2000)
    })
    // H3 这类 9 图 10 节点的视频工作流，单条跑十几分钟是常态；原来 10 分钟上限会把
    // 还在正常跑的任务判成超时（远程照跑、白扣费、本地拿不到成片）。放宽到 30 分钟。
    const done = await Promise.race([
      deps.client.waitFor(created.data, { timeoutMs: 30 * 60_000 }),
      stopped
    ])
    if (pollTimer) clearInterval(pollTimer)
    if (done === null) {
      await deps.client.cancel(created.data)
      return cancelledResult
    }
    // 等待结束（无论成功/失败）先看本地是否已中断：已中断则跳过下载、落库与用量记账
    if (isCancelled()) {
      await deps.client.cancel(created.data)
      return cancelledResult
    }
    if (!done.ok) return { ok: false, code: done.error.code, message: done.error.message, retryable: done.error.retryable, ...diag(done.error) }
    if (done.data.status === 'failed') {
      const msg = done.data.error ?? 'RunningHub 任务失败'
      return { ok: false, code: msg === 'OOM' ? 'OOM' : 'PROVIDER_ERROR', message: msg === 'OOM' ? '显存不足（OOM），未自动降级；请减少参考图/降低分辨率/缩短时长' : msg, retryable: false, ...diag({ message: msg, cause: JSON.stringify({ taskId: remoteTaskId, code: done.data.code, msg: done.data.msg, raw: done.data.raw }) }) }
    }
    const fileUrl = done.data.fileUrl
    if (!fileUrl) return { ok: false, code: 'PROVIDER_ERROR', message: 'RunningHub 未返回文件地址', ...diag({ message: 'RunningHub 未返回文件地址', cause: JSON.stringify({ taskId: remoteTaskId, status: done.data.status, raw: done.data.raw }) }) }

    const bytes = await (deps.download ?? defaultDownload)(fileUrl)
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

    const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      randomUUID(),
      project.id,
      'generated',
      `片段-${sha.slice(0, 8)}`,
      JSON.stringify([]),
      JSON.stringify([{ path: rel, sha256: sha, bytes: bytes.length }]),
      JSON.stringify({
        taskId: created.data,
        profileId,
        duration: durationMeta,
        aspect: aspectMeta,
        ...(task.shot ? { shot: task.shot } : {})
      }),
      'ready'
    )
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

/** 常用画幅直接给标准分辨率（720p 档，32 的倍数），避免算出模型没见过的尺寸 */
const ASPECT_DIMS: Record<string, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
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
