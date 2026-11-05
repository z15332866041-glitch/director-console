import { net } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { NodeInfo, RunningHubClient } from '@dc/adapters'
import type { GenerationExecutor } from './generationService'

export interface ExecutorDeps {
  getDb: (path: string) => DatabaseSync | null
  client: RunningHubClient
  download?: (url: string) => Promise<Buffer>
  onUsage?: (info: { projectPath: string; taskId: string; segmentNo: number; elapsedMs: number; costCoins?: number }) => void
  silencePath?: string
}

interface SlotRow {
  nodeId: string
  classType: string
  fieldName: string
  mediaType: 'text' | 'image' | 'audio' | 'other'
}

export function createRunningHubExecutor(projectPath: string, deps: ExecutorDeps): GenerationExecutor {
  return async (task) => {
    const db = deps.getDb(projectPath)
    if (!db) return { ok: false, code: 'PROJECT_NOT_FOUND', message: '项目未打开' }
    const gen = db
      .prepare('SELECT workflow_profile_id FROM generation WHERE id = ?')
      .get(task.id) as { workflow_profile_id: string | null } | undefined
    if (!gen?.workflow_profile_id) {
      return { ok: false, code: 'VALIDATION', message: '任务没有绑定工作流档案' }
    }
    const profile = db
      .prepare('SELECT workflow_id, mapping FROM workflow_profile WHERE id = ?')
      .get(gen.workflow_profile_id) as { workflow_id: string; mapping: string | null } | undefined
    if (!profile) return { ok: false, code: 'NOT_FOUND', message: '工作流档案不存在' }
    const startedAt = Date.now()
    const slots = profile.mapping ? (JSON.parse(profile.mapping) as SlotRow[]) : []
    const textSlots = slots.filter((s) => s.mediaType === 'text')
    const imageSlots = slots.filter((s) => s.mediaType === 'image')
    const audioSlots = slots.filter((s) => s.mediaType === 'audio')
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

    const created = await deps.client.createTask({ workflowId: profile.workflow_id, nodeInfoList })
    if (!created.ok) return { ok: false, code: created.error.code, message: created.error.message, retryable: created.error.retryable }

    const done = await deps.client.waitFor(created.data)
    if (!done.ok) return { ok: false, code: done.error.code, message: done.error.message, retryable: done.error.retryable }
    if (done.data.status === 'failed') {
      const msg = done.data.error ?? 'RunningHub 任务失败'
      return { ok: false, code: msg === 'OOM' ? 'OOM' : 'PROVIDER_ERROR', message: msg === 'OOM' ? '显存不足（OOM），未自动降级；请减少参考图/降低分辨率/缩短时长' : msg, retryable: false }
    }
    const fileUrl = done.data.fileUrl
    if (!fileUrl) return { ok: false, code: 'PROVIDER_ERROR', message: 'RunningHub 未返回文件地址' }

    const bytes = await (deps.download ?? defaultDownload)(fileUrl)
    const sha = createHash('sha256').update(bytes).digest('hex')
    const segDir = join(projectPath, '生成', `段${String(task.segmentNo).padStart(2, '0')}`)
    mkdirSync(segDir, { recursive: true })
    const file = join(segDir, `段${String(task.segmentNo).padStart(2, '0')}-V${task.version}.mp4`)
    writeFileSync(file, bytes)
    const rel = file.slice(projectPath.length + 1).replace(/\\/g, '/')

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
      JSON.stringify({ taskId: created.data, profileId: gen.workflow_profile_id }),
      'ready'
    )
    deps.onUsage?.({
      projectPath,
      taskId: created.data,
      segmentNo: task.segmentNo,
      elapsedMs: Date.now() - startedAt,
      ...(typeof done.data.costCoins === 'number' ? { costCoins: done.data.costCoins } : {})
    })
    return { ok: true, file: rel }
  }
}

async function defaultDownload(url: string): Promise<Buffer> {
  const res = await net.fetch(url)
  if (!res.ok) throw new Error(`下载失败（${res.status}）`)
  return Buffer.from(await res.arrayBuffer())
}
