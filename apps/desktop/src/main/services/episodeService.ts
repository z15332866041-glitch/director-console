import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { EpisodeStatusSchema, appError } from '@dc/contracts'
import type { Episode, EpisodeStatus } from '@dc/contracts'

/** 迁移/新建项目时默认集的标题。 */
export const DEFAULT_EPISODE_TITLE = '第 1 集'

function nowIso(): string {
  return new Date().toISOString()
}

function rowToEpisode(row: Record<string, unknown>): Episode {
  const status = EpisodeStatusSchema.safeParse(row['status'])
  return {
    id: String(row['id']),
    projectId: String(row['project_id']),
    no: Number(row['no']),
    title: String(row['title']),
    status: status.success ? status.data : 'pending',
    sourcePath: (row['source_path'] as string | null) ?? null,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at'])
  }
}

function selectById(db: DatabaseSync, id: string): Record<string, unknown> | undefined {
  return db.prepare('SELECT * FROM episode WHERE id = ?').get(id) as Record<string, unknown> | undefined
}

function selectByNo(db: DatabaseSync, projectId: string, no: number): Record<string, unknown> | undefined {
  return db.prepare('SELECT * FROM episode WHERE project_id = ? AND no = ?').get(projectId, no) as
    | Record<string, unknown>
    | undefined
}

/** 集占位剧本：每集固定一份，尚未导入时 structured 为 NULL（读剧本的服务必须过滤 NULL）。 */
function insertScriptDocPlaceholder(db: DatabaseSync, projectId: string, episodeId: string): void {
  db.prepare(
    'INSERT INTO script_doc (id, project_id, episode_id, src_path, kind, structured) VALUES (?, ?, ?, ?, ?, NULL)'
  ).run(randomUUID(), projectId, episodeId, '', 'prose')
}

function insertEpisodeRow(
  db: DatabaseSync,
  projectId: string,
  no: number,
  title: string,
  sourcePath: string | null
): Episode {
  const id = randomUUID()
  const at = nowIso()
  db.prepare(
    'INSERT INTO episode (id, project_id, no, title, status, source_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, projectId, no, title, 'pending', sourcePath, at, at)
  insertScriptDocPlaceholder(db, projectId, id)
  return rowToEpisode(selectById(db, id)!)
}

/** 当前库里的项目 id（一个项目库只有一条 project 记录）。 */
export function currentProjectId(db: DatabaseSync): string | null {
  const row = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
  return row?.id ?? null
}

/**
 * 幂等保证「每个项目至少一集」：
 * - 已有集 → 返回 no 最小的一集；
 * - 一集都没有（理论只在旧库/异常库出现）→ 建「第 1 集」并带占位 script_doc。
 */
export function ensureDefaultEpisode(db: DatabaseSync, projectId?: string): Episode {
  const pid = projectId ?? currentProjectId(db)
  if (!pid) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
  const existing = db.prepare('SELECT * FROM episode WHERE project_id = ? ORDER BY no LIMIT 1').get(pid) as
    | Record<string, unknown>
    | undefined
  if (existing) return rowToEpisode(existing)
  return insertEpisodeRow(db, pid, 1, DEFAULT_EPISODE_TITLE, null)
}

/**
 * 幂等按集号取/建一集（导入拆分用）：
 * - 已存在 → 只补标题/来源路径，不动已有内容；
 * - 不存在 → 建集 + 占位 script_doc。
 * 不自己开事务：调用方（导入流程）统一包事务。
 */
export function ensureEpisode(
  db: DatabaseSync,
  projectId: string,
  no: number,
  title?: string,
  sourcePath?: string
): Episode {
  validateNo(no)
  const existing = selectByNo(db, projectId, no)
  if (existing) {
    const ep = rowToEpisode(existing)
    const nextTitle = title?.trim()
    if (nextTitle && nextTitle !== ep.title) {
      db.prepare('UPDATE episode SET title = ?, updated_at = ? WHERE id = ?').run(nextTitle, nowIso(), ep.id)
    }
    if (sourcePath && sourcePath !== ep.sourcePath) {
      db.prepare('UPDATE episode SET source_path = ?, updated_at = ? WHERE id = ?').run(sourcePath, nowIso(), ep.id)
    }
    return rowToEpisode(selectById(db, ep.id)!)
  }
  return insertEpisodeRow(db, projectId, no, title?.trim() || `第 ${no} 集`, sourcePath ?? null)
}

export function getEpisodeById(db: DatabaseSync, id: string): Episode | null {
  const row = selectById(db, id)
  return row ? rowToEpisode(row) : null
}

/**
 * 是否默认集（本项目 no 最小的一集）。
 * 默认集沿用旧的扁平落盘路径，其余集写到各自子目录，避免多集互相覆盖。
 */
export function isDefaultEpisode(db: DatabaseSync, episode: Episode): boolean {
  const row = db.prepare('SELECT MIN(no) AS n FROM episode WHERE project_id = ?').get(episode.projectId) as {
    n: number | null
  }
  return row.n === episode.no
}

/** 非默认集的落盘子目录名（如「第02集」）；默认集返回 null，表示继续用旧扁平路径。 */
export function episodeFileTag(db: DatabaseSync, episode: Episode): string | null {
  if (isDefaultEpisode(db, episode)) return null
  return `第${String(episode.no).padStart(2, '0')}集`
}

export interface SegmentRef {
  id: string
  no: number
  episodeId: string
  episodeNo: number
  /** 非默认集的落盘子目录名；默认集为 null（沿用旧扁平路径） */
  fileTag: string | null
}

/**
 * 按「集 + 集内段号」取段。
 * 多集之后段号只在集内唯一，任何按 no 的读写都必须先定集；
 * 不传 episodeId 时落到默认集，旧调用行为不变。
 * 兜底条件 `OR episode_id IS NULL` 只服务 v11 之前手工插入的旧行（真实数据迁移时已全部回填），
 * 优先取有明确集归属的行，避免旧行抢走本期段。
 */
export function resolveSegmentRef(
  db: DatabaseSync,
  no: number,
  episodeId?: string | null
): SegmentRef | null {
  const episode = resolveEpisode(db, episodeId)
  if (!episode) return null
  const row = db
    .prepare(
      `SELECT id, no FROM segment
       WHERE no = ? AND (episode_id = ? OR episode_id IS NULL)
       ORDER BY CASE WHEN episode_id IS NULL THEN 1 ELSE 0 END, rowid
       LIMIT 1`
    )
    .get(no, episode.id) as { id: string; no: number } | undefined
  if (!row) return null
  return {
    id: String(row.id),
    no: Number(row.no),
    episodeId: episode.id,
    episodeNo: episode.no,
    fileTag: episodeFileTag(db, episode)
  }
}

export function listEpisodes(db: DatabaseSync): Episode[] {
  const projectId = currentProjectId(db)
  if (!projectId) return []
  const rows = db.prepare('SELECT * FROM episode WHERE project_id = ? ORDER BY no').all(projectId) as Record<
    string,
    unknown
  >[]
  return rows.map(rowToEpisode)
}

/**
 * 解析本次操作归属的集。
 * - explicit 有值 → 必须是本项目的集，找不到直接报错（避免跨集串数据）；
 * - 不传 → 默认「第 1 集」（no 最小）；一集都没有时补建默认集。
 * 旧调用（不传 episodeId）因此保持可用，且始终落到默认集。
 */
export function resolveEpisode(db: DatabaseSync, explicit?: string | null): Episode | null {
  const projectId = currentProjectId(db)
  if (!projectId) return null
  if (explicit) {
    const row = selectById(db, explicit)
    if (!row || String(row['project_id']) !== projectId) {
      throw appError('validate', 'NOT_FOUND', `找不到该集：${explicit}`)
    }
    return rowToEpisode(row)
  }
  const first = db.prepare('SELECT * FROM episode WHERE project_id = ? ORDER BY no LIMIT 1').get(projectId) as
    | Record<string, unknown>
    | undefined
  if (first) return rowToEpisode(first)
  return ensureDefaultEpisode(db, projectId)
}

export function updateEpisode(
  db: DatabaseSync,
  id: string,
  patch: { title?: string; status?: EpisodeStatus; sourcePath?: string | null }
): Episode | null {
  const existing = selectById(db, id)
  if (!existing) return null
  const sets: string[] = []
  const params: (string | null)[] = []
  if (patch.title !== undefined) {
    const title = patch.title.trim()
    if (!title) throw appError('validate', 'VALIDATION', '集标题不能为空')
    sets.push('title = ?')
    params.push(title)
  }
  if (patch.status !== undefined) {
    const parsed = EpisodeStatusSchema.safeParse(patch.status)
    if (!parsed.success) {
      throw appError('validate', 'VALIDATION', `集状态不合法：${String(patch.status)}`)
    }
    sets.push('status = ?')
    params.push(parsed.data)
  }
  if (patch.sourcePath !== undefined) {
    sets.push('source_path = ?')
    params.push(patch.sourcePath)
  }
  if (sets.length === 0) return rowToEpisode(existing)
  sets.push('updated_at = ?')
  params.push(nowIso())
  db.prepare(`UPDATE episode SET ${sets.join(', ')} WHERE id = ?`).run(...params, id)
  return rowToEpisode(selectById(db, id)!)
}

function validateNo(no: number): void {
  if (!Number.isInteger(no) || no < 1) {
    throw appError('validate', 'VALIDATION', `集号必须是正整数：${String(no)}`)
  }
}

/** 删除一集：先清该集的镜头/分镜/生成/审批/提示词，再删剧本与集本身。 */
function deleteEpisodeCascade(db: DatabaseSync, episodeId: string): void {
  db.exec('BEGIN')
  try {
    const segIds = db.prepare('SELECT id FROM segment WHERE episode_id = ?').all(episodeId) as { id: string }[]
    const placeholders = segIds.map(() => '?').join(',')
    if (segIds.length > 0) {
      db.prepare(`DELETE FROM shot WHERE segment_id IN (${placeholders})`).run(...segIds.map((s) => s.id))
      db.prepare(`DELETE FROM prompt_rev WHERE segment_id IN (${placeholders})`).run(...segIds.map((s) => s.id))
      db.prepare(`DELETE FROM qc_finding WHERE segment_id IN (${placeholders})`).run(...segIds.map((s) => s.id))
      // 兼容手工插入的旧行：generation/approval 的 episode_id 可能为空，按 segment_id 兜底清干净
      db.prepare(`DELETE FROM generation WHERE segment_id IN (${placeholders})`).run(...segIds.map((s) => s.id))
      db.prepare(`DELETE FROM approval WHERE segment_id IN (${placeholders})`).run(...segIds.map((s) => s.id))
    }
    db.prepare('DELETE FROM generation WHERE episode_id = ?').run(episodeId)
    db.prepare('DELETE FROM approval WHERE episode_id = ?').run(episodeId)
    db.prepare('DELETE FROM segment WHERE episode_id = ?').run(episodeId)
    db.prepare('DELETE FROM script_doc WHERE episode_id = ?').run(episodeId)
    // 用量台账是账：删集不删历史流水，只把集归属置空，退回「全项目」口径
    db.prepare('UPDATE usage_log SET episode_id = NULL WHERE episode_id = ?').run(episodeId)
    db.prepare('DELETE FROM episode WHERE id = ?').run(episodeId)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export interface EpisodeService {
  list(input: { projectPath: string }): Episode[]
  create(input: { projectPath: string; title?: string; no?: number; sourcePath?: string }): Episode
  rename(input: { projectPath: string; id: string; title: string }): Episode
  remove(input: { projectPath: string; id: string }): { removed: string }
  reorder(input: { projectPath: string; ids: string[] }): Episode[]
  setStatus(input: { projectPath: string; id: string; status: EpisodeStatus }): Episode
  resolve(input: { projectPath: string; episodeId?: string }): Episode | null
}

export function createEpisodeService(deps: { getDb: (path: string) => DatabaseSync | null }): EpisodeService {
  function dbOrThrow(projectPath: string): DatabaseSync {
    const db = deps.getDb(projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  function requireProject(db: DatabaseSync): string {
    const id = currentProjectId(db)
    if (!id) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
    return id
  }

  return {
    list({ projectPath }) {
      return listEpisodes(dbOrThrow(projectPath))
    },

    create({ projectPath, title, no, sourcePath }) {
      const db = dbOrThrow(projectPath)
      const projectId = requireProject(db)
      const maxRow = db.prepare('SELECT MAX(no) AS n FROM episode WHERE project_id = ?').get(projectId) as {
        n: number | null
      }
      const nextNo = no ?? (maxRow.n ?? 0) + 1
      validateNo(nextNo)
      if (selectByNo(db, projectId, nextNo)) {
        throw appError('validate', 'VALIDATION', `第 ${nextNo} 集已存在`)
      }
      db.exec('BEGIN')
      try {
        const episode = insertEpisodeRow(db, projectId, nextNo, title?.trim() || `第 ${nextNo} 集`, sourcePath ?? null)
        db.exec('COMMIT')
        return episode
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
    },

    rename({ projectPath, id, title }) {
      const db = dbOrThrow(projectPath)
      const updated = updateEpisode(db, id, { title })
      if (!updated) throw appError('validate', 'NOT_FOUND', `找不到该集：${id}`)
      return updated
    },

    remove({ projectPath, id }) {
      const db = dbOrThrow(projectPath)
      const projectId = requireProject(db)
      const target = selectById(db, id)
      if (!target || String(target['project_id']) !== projectId) {
        throw appError('validate', 'NOT_FOUND', `找不到该集：${id}`)
      }
      const count = db.prepare('SELECT COUNT(*) AS c FROM episode WHERE project_id = ?').get(projectId) as {
        c: number
      }
      if (count.c <= 1) {
        throw appError('validate', 'VALIDATION', '至少保留一集，不能删除最后一集')
      }
      deleteEpisodeCascade(db, id)
      return { removed: id }
    },

    reorder({ projectPath, ids }) {
      const db = dbOrThrow(projectPath)
      const projectId = requireProject(db)
      const all = db.prepare('SELECT * FROM episode WHERE project_id = ? ORDER BY no').all(projectId) as Record<
        string,
        unknown
      >[]
      if (all.length === 0) return []
      const known = new Set(all.map((row) => String(row['id'])))
      const seen = new Set<string>()
      for (const id of ids) {
        if (!known.has(id)) throw appError('validate', 'VALIDATION', `集不在本项目：${id}`)
        if (seen.has(id)) throw appError('validate', 'VALIDATION', `集重复排列：${id}`)
        seen.add(id)
      }
      if (ids.length === 0) throw appError('validate', 'VALIDATION', '排序列表不能为空')
      const rest = all.map((row) => String(row['id'])).filter((id) => !seen.has(id))
      const ordered = [...ids, ...rest]

      db.exec('BEGIN')
      try {
        // 先整体挪到现有最大集号之后，避开 UNIQUE(project_id, no) 的中间态冲突
        const maxNo = all.reduce((max, row) => Math.max(max, Number(row['no'])), 0)
        const offset = maxNo + all.length + 1
        db.prepare('UPDATE episode SET no = no + ? WHERE project_id = ?').run(offset, projectId)
        const at = nowIso()
        ordered.forEach((id, index) => {
          db.prepare('UPDATE episode SET no = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(
            index + 1,
            at,
            id,
            projectId
          )
        })
        db.exec('COMMIT')
      } catch (e) {
        db.exec('ROLLBACK')
        throw e
      }
      return listEpisodes(db)
    },

    setStatus({ projectPath, id, status }) {
      const db = dbOrThrow(projectPath)
      const updated = updateEpisode(db, id, { status })
      if (!updated) throw appError('validate', 'NOT_FOUND', `找不到该集：${id}`)
      return updated
    },

    resolve({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return null
      return resolveEpisode(db, episodeId)
    }
  }
}
