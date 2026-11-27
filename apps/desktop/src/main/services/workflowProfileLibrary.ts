import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'

/**
 * 用户级「默认工作流档案」库。
 *
 * 背景：档案原本只存在项目库（`workflow_profile` 表）里，导致「在 A 项目导过一次，
 * 新建 B 项目还是要再导一次」。用户的预期是：同一个用户导一次，之后新项目默认就带上。
 *
 * 做法（不动现有表结构、不改变「档案属于项目」的语义）：
 * - 用户数据目录存一份库文件 `workflow-profiles.json`，按 workflowId 去重。
 * - 打开项目时：先把项目里的档案**同步进库**（第一个项目教会库），
 *   若该项目一条档案都没有，则把库里的档案**复制进来**当默认。
 * - 之后用户在项目里改映射/能力，只影响该项目；库只在导入与首次同步时更新，避免互相覆盖。
 */

export interface LibraryProfile {
  name: string
  provider: string
  workflowId: string
  sourceGraph: string
  neededSlots: string | null
  slotPolicy: string
  mapping: string | null
  capability: string | null
}

interface LibraryFile {
  profiles: LibraryProfile[]
}

export interface WorkflowProfileLibrary {
  /** 读取库内容（去重后的档案列表） */
  list(): LibraryProfile[]
  /** 把一份档案写进库（按 workflowId 覆盖同名条目） */
  save(profile: LibraryProfile | (LibraryProfile & { projectPath?: string })): void
  /** 把项目里已有的档案同步进库（让第一个项目教会库） */
  syncFromProject(db: DatabaseSync): number
  /** 项目一条档案都没有时，把库里的档案复制进项目；返回复制条数 */
  seedProject(db: DatabaseSync): number
}

function readFileSafe(path: string): LibraryFile {
  try {
    if (!existsSync(path)) return { profiles: [] }
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    if (!raw || typeof raw !== 'object') return { profiles: [] }
    const list = (raw as { profiles?: unknown }).profiles
    if (!Array.isArray(list)) return { profiles: [] }
    return {
      profiles: list.filter(
        (p): p is LibraryProfile =>
          Boolean(
            p &&
              typeof p === 'object' &&
              typeof (p as LibraryProfile).workflowId === 'string' &&
              typeof (p as LibraryProfile).sourceGraph === 'string'
          )
      )
    }
  } catch {
    return { profiles: [] }
  }
}

export function createWorkflowProfileLibrary(deps: { filePath: string }): WorkflowProfileLibrary {
  const write = (file: LibraryFile): void => {
    mkdirSync(dirname(deps.filePath), { recursive: true })
    writeFileSync(deps.filePath, JSON.stringify(file, null, 2), 'utf-8')
  }

  const upsert = (file: LibraryFile, profile: LibraryProfile): void => {
    const idx = file.profiles.findIndex((p) => p.workflowId === profile.workflowId)
    if (idx >= 0) file.profiles[idx] = profile
    else file.profiles.push(profile)
  }

  return {
    list() {
      return readFileSafe(deps.filePath).profiles
    },

    save(input) {
      // 允许上游多带 projectPath（工作流服务回调会带），落库时忽略
      const profile: LibraryProfile = {
        name: input.name,
        provider: input.provider,
        workflowId: input.workflowId,
        sourceGraph: input.sourceGraph,
        neededSlots: input.neededSlots,
        slotPolicy: input.slotPolicy,
        mapping: input.mapping,
        capability: input.capability
      }
      const file = readFileSafe(deps.filePath)
      upsert(file, profile)
      write(file)
    },

    syncFromProject(db) {
      const rows = db
        .prepare(
          'SELECT name, provider, workflow_id, source_graph, needed_slots, slot_policy, mapping, capability FROM workflow_profile'
        )
        .all() as {
        name: string
        provider: string
        workflow_id: string
        source_graph: string | null
        needed_slots: string | null
        slot_policy: string
        mapping: string | null
        capability: string | null
      }[]
      if (rows.length === 0) return 0
      const file = readFileSafe(deps.filePath)
      let changed = 0
      for (const row of rows) {
        if (!row.source_graph || !row.workflow_id) continue
        const next: LibraryProfile = {
          name: row.name,
          provider: row.provider,
          workflowId: row.workflow_id,
          sourceGraph: row.source_graph,
          neededSlots: row.needed_slots,
          slotPolicy: row.slot_policy,
          mapping: row.mapping,
          capability: row.capability
        }
        const before = file.profiles.find((p) => p.workflowId === next.workflowId)
        upsert(file, next)
        if (JSON.stringify(before) !== JSON.stringify(next)) changed++
      }
      if (changed > 0) write(file)
      return changed
    },

    seedProject(db) {
      const count = db.prepare('SELECT COUNT(*) AS c FROM workflow_profile').get() as { c: number } | undefined
      if ((count?.c ?? 0) > 0) return 0
      const profiles = readFileSafe(deps.filePath).profiles
      if (profiles.length === 0) return 0
      const insert = db.prepare(
        `INSERT INTO workflow_profile (id, name, provider, workflow_id, source_graph, needed_slots, slot_policy, mapping, capability, derived, audit, verified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`
      )
      let seeded = 0
      for (const p of profiles) {
        insert.run(
          randomUUID(),
          p.name,
          p.provider,
          p.workflowId,
          p.sourceGraph,
          p.neededSlots,
          p.slotPolicy,
          p.mapping,
          p.capability
        )
        seeded++
      }
      return seeded
    }
  }
}
