import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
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
  importPath(input: { projectPath: string; name: string; workflowId: string; filePath: string }): WorkflowProfile
}

export function createWorkflowService(deps: { getDb: (path: string) => DatabaseSync | null }): WorkflowService {
  function rowToProfile(row: Record<string, unknown>): WorkflowProfile {
    const slots = row['mapping'] ? (JSON.parse(String(row['mapping'])) as WorkflowSlot[]) : []
    return {
      id: String(row['id']),
      name: String(row['name']),
      provider: String(row['provider']),
      workflowId: String(row['workflow_id']),
      slots,
      summary: slotSummary(slots)
    }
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
        JSON.stringify({ audioSlots: summary.audio, imageSlots: summary.image, textSlots: summary.text })
      )
      commitAll(projectPath, `[⑥工作流] 导入: ${name}（文本 ${summary.text}/图 ${summary.image}/音 ${summary.audio}）`)
      return { id, name: name.trim(), provider: 'runninghub', workflowId: workflowId.trim(), slots, summary }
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
      db.prepare('UPDATE workflow_profile SET mapping = ?, capability = ? WHERE id = ?').run(
        JSON.stringify(slots),
        JSON.stringify({ audioSlots: summary.audio, imageSlots: summary.image, textSlots: summary.text }),
        id
      )
      commitAll(projectPath, `[⑥工作流] 更新映射: ${id.slice(0, 8)}`)
      const fresh = db.prepare('SELECT * FROM workflow_profile WHERE id = ?').get(id) as Record<string, unknown>
      return rowToProfile(fresh)
    }
  }
}
