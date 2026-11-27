import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { appError, detectModelCapabilityKey, normalizeModelCapability } from '@dc/contracts'
import type { ModelCapabilityLimits, WorkflowCapability } from '@dc/contracts'
import { commitAll } from './workspaceService'
import { probeWorkflowSlots, slotSummary } from './workflowProbe'
import type { WorkflowSlot } from './workflowProbe'

export interface WorkflowProfile {
  id: string
  name: string
  provider: string
  workflowId: string
  slots: WorkflowSlot[]
  summary: { text: number; image: number; audio: number }
  /** 模型能力上限；导入时按模型名填默认，UI 改过后以库里的配置为准。 */
  capability: WorkflowCapability
}

export interface WorkflowService {
  list(input: { projectPath: string }): WorkflowProfile[]
  importProfile(input: {
    projectPath: string
    name: string
    workflowId: string
    graphJson: string
  }): WorkflowProfile
  updateMapping(input: { projectPath: string; id: string; slots: WorkflowSlot[] }): WorkflowProfile
  setCapability(input: {
    projectPath: string
    id: string
    capability: Partial<ModelCapabilityLimits>
  }): WorkflowProfile
  importPath(input: { projectPath: string; name: string; workflowId: string; filePath: string }): WorkflowProfile
}

export function createWorkflowService(deps: {
  getDb: (path: string) => DatabaseSync | null
  /** 导入成功后回调：主进程据此写用户级默认档案库，之后新项目自动带上 */
  onProfileImported?: (profile: {
    projectPath: string
    name: string
    provider: string
    workflowId: string
    sourceGraph: string
    neededSlots: string | null
    slotPolicy: string
    mapping: string | null
    capability: string | null
  }) => void
}): WorkflowService {
  function capabilityOfRow(row: Record<string, unknown>, slots?: WorkflowSlot[]): WorkflowCapability {
    let raw: Record<string, unknown> = {}
    try {
      const parsed = row['capability'] ? (JSON.parse(String(row['capability'])) as unknown) : null
      if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>
    } catch {
      raw = {}
    }
    const summary = slotSummary(slots ?? (row['mapping'] ? (JSON.parse(String(row['mapping'])) as WorkflowSlot[]) : []))
    const limits = normalizeModelCapability(raw, {
      name: String(row['name'] ?? ''),
      workflowId: String(row['workflow_id'] ?? '')
    })
    return {
      ...raw,
      maxImages: limits.maxImages,
      maxAudioClips: limits.maxAudioClips,
      maxAudioSeconds: limits.maxAudioSeconds,
      supportedSizes: Array.isArray(raw['supportedSizes']) ? (raw['supportedSizes'] as string[]) : [],
      // 旧库把 audioSlots 存成数量（兼容执行器/预检），也可能是数组；两种都保留
      audioSlots: (raw['audioSlots'] ?? []) as unknown as WorkflowCapability['audioSlots'],
      imageSlots: typeof raw['imageSlots'] === 'number' ? raw['imageSlots'] : summary.image,
      textSlots: typeof raw['textSlots'] === 'number' ? raw['textSlots'] : summary.text,
      audioRefMax: typeof raw['audioRefMax'] === 'number' ? raw['audioRefMax'] : 0
    } as WorkflowCapability
  }

  function rowToProfile(row: Record<string, unknown>): WorkflowProfile {
    const slots = row['mapping'] ? (JSON.parse(String(row['mapping'])) as WorkflowSlot[]) : []
    return {
      id: String(row['id']),
      name: String(row['name']),
      provider: String(row['provider']),
      workflowId: String(row['workflow_id']),
      slots,
      summary: slotSummary(slots),
      capability: capabilityOfRow(row, slots)
    }
  }

  function capabilityForImport(input: {
    name: string
    workflowId: string
    graphJson: string
    summary: { text: number; image: number; audio: number }
  }): WorkflowCapability {
    const limits = normalizeModelCapability(null, {
      name: input.name,
      workflowId: input.workflowId,
      graphJson: input.graphJson
    })
    return {
      maxImages: limits.maxImages,
      maxAudioClips: limits.maxAudioClips,
      maxAudioSeconds: limits.maxAudioSeconds,
      supportedSizes: [],
      audioSlots: input.summary.audio as unknown as WorkflowCapability['audioSlots'],
      imageSlots: input.summary.image,
      textSlots: input.summary.text,
      audioRefMax: 0
    } as WorkflowCapability
  }

  return {
    list({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const rows = db.prepare('SELECT * FROM workflow_profile ORDER BY name').all() as Record<string, unknown>[]
      return rows.map(rowToProfile)
    },

    importProfile({ projectPath, name, workflowId, graphJson }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!name.trim() || !workflowId.trim()) throw appError('validate', 'VALIDATION', '名称与 workflowId 必填')
      let slots: WorkflowSlot[]
      try {
        slots = probeWorkflowSlots(graphJson)
      } catch (e) {
        throw appError('validate', 'VALIDATION', e instanceof Error ? e.message : String(e))
      }
      if (slots.length === 0) throw appError('validate', 'VALIDATION', '没有识别到可写槽位（文本/图片/音频）')
      const summary = slotSummary(slots)
      const id = randomUUID()
      const capability = capabilityForImport({ name: name.trim(), workflowId: workflowId.trim(), graphJson, summary })
      db.prepare(
        `INSERT INTO workflow_profile (id, name, provider, workflow_id, source_graph, needed_slots, slot_policy, mapping, capability, derived, audit, verified_at)
         VALUES (?, ?, 'runninghub', ?, ?, ?, 'derive', ?, ?, NULL, NULL, NULL)`
      ).run(
        id,
        name.trim(),
        workflowId.trim(),
        graphJson,
        JSON.stringify({ text: summary.text, image: summary.image, audio: summary.audio }),
        JSON.stringify(slots),
        JSON.stringify(capability)
      )
      try {
        deps.onProfileImported?.({
          projectPath,
          name: name.trim(),
          provider: 'runninghub',
          workflowId: workflowId.trim(),
          sourceGraph: graphJson,
          neededSlots: JSON.stringify({ text: summary.text, image: summary.image, audio: summary.audio }),
          slotPolicy: 'derive',
          mapping: JSON.stringify(slots),
          capability: JSON.stringify(capability)
        })
      } catch {
        /* 记用户级库失败不影响导入本身 */
      }
      const detected = detectModelCapabilityKey({ name, workflowId, graphJson })
      commitAll(
        projectPath,
        `[⑥工作流] 导入: ${name}（文本 ${summary.text}/图 ${summary.image}/音 ${summary.audio}，能力 ${detected ?? '未知模型'} ${capability.maxImages}图/${capability.maxAudioClips}音/${capability.maxAudioSeconds}s）`
      )
      return {
        id,
        name: name.trim(),
        provider: 'runninghub',
        workflowId: workflowId.trim(),
        slots,
        summary,
        capability
      }
    },

    importPath({ projectPath, name, workflowId, filePath }) {
      let graphJson: string
      try {
        graphJson = readFileSync(filePath, 'utf-8')
      } catch (e) {
        throw appError('validate', 'VALIDATION', `读不到工作流文件：${e instanceof Error ? e.message : String(e)}`)
      }
      return this.importProfile({ projectPath, name, workflowId, graphJson })
    },

    updateMapping({ projectPath, id, slots }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT id FROM workflow_profile WHERE id = ?').get(id) as { id: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到工作流档案')
      const summary = slotSummary(slots)
      const freshRow = db.prepare('SELECT * FROM workflow_profile WHERE id = ?').get(id) as Record<string, unknown>
      const existing = capabilityOfRow(freshRow)
      const capability: WorkflowCapability = {
        ...existing,
        maxImages: existing.maxImages,
        maxAudioClips: existing.maxAudioClips,
        maxAudioSeconds: existing.maxAudioSeconds,
        audioSlots: summary.audio as unknown as WorkflowCapability['audioSlots'],
        imageSlots: summary.image,
        textSlots: summary.text
      }
      db.prepare('UPDATE workflow_profile SET mapping = ?, capability = ? WHERE id = ?').run(
        JSON.stringify(slots),
        JSON.stringify(capability),
        id
      )
      commitAll(projectPath, `[⑥工作流] 更新映射: ${id.slice(0, 8)}`)
      const fresh = db.prepare('SELECT * FROM workflow_profile WHERE id = ?').get(id) as Record<string, unknown>
      return rowToProfile(fresh)
    },

    setCapability({ projectPath, id, capability }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM workflow_profile WHERE id = ?').get(id) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到工作流档案')
      const current = capabilityOfRow(row)
      const merged: WorkflowCapability = {
        ...current,
        ...(capability.maxImages === undefined ? {} : { maxImages: Math.max(0, Math.floor(capability.maxImages)) }),
        ...(capability.maxAudioClips === undefined
          ? {}
          : { maxAudioClips: Math.max(0, Math.floor(capability.maxAudioClips)) }),
        ...(capability.maxAudioSeconds === undefined
          ? {}
          : { maxAudioSeconds: Math.max(0, capability.maxAudioSeconds) })
      }
      db.prepare('UPDATE workflow_profile SET capability = ? WHERE id = ?').run(JSON.stringify(merged), id)
      commitAll(
        projectPath,
        `[⑥工作流] 能力上限: ${String(row['name'])}（${merged.maxImages}图/${merged.maxAudioClips}音/${merged.maxAudioSeconds}s）`
      )
      const fresh = db.prepare('SELECT * FROM workflow_profile WHERE id = ?').get(id) as Record<string, unknown>
      return rowToProfile(fresh)
    }
  }
}
