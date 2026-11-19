import { copyFileSync, existsSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

/**
 * 旧版本成片回收。
 *
 * 需求：每段目录只留「最后一次生成」的视频，之前重跑不用的视频挪到回收站目录，保持目录整齐。
 *
 * 规则（不删任何文件，只移动）：
 * - 只动 `生成/` 下的文件，已经在 `回收站/` 里的跳过（幂等，重复跑不会套娃）。
 * - 目标路径镜像原目录结构：`生成/第01集/段05/段05-V1.mp4` → `回收站/生成/第01集/段05/段05-V1.mp4`
 * - 目标已存在同名文件时不覆盖，加 `-2`、`-3` 后缀。
 * - DB 里对应 generation.file 一起改成新路径，版本列表/预览/审批仍能打开。
 * - 段级成片与分镜单镜头成片互不干扰：只有同一段（同一镜头）的旧版本才会被回收。
 */

export const RECYCLE_ROOT = '回收站'

/** 该文件是否已经在回收站里 */
function alreadyRecycled(rel: string): boolean {
  return rel.startsWith(`${RECYCLE_ROOT}/`) || rel.startsWith(`${RECYCLE_ROOT}\\`)
}

/** 目标重名时依次尝试 -2、-3…，绝不覆盖已有文件 */
function uniqueRelPath(projectPath: string, relDir: string, name: string): string {
  const ext = /\.[^.]+$/.exec(name)?.[0] ?? ''
  const stem = ext ? name.slice(0, -ext.length) : name
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? name : `${stem}-${i}${ext}`
    const rel = `${relDir}/${candidate}`
    if (!existsSync(join(projectPath, rel))) return rel
  }
  return `${relDir}/${stem}-${Date.now()}${ext}`
}

/** 跨盘移动会 EXDEV：退回「复制 + 删源」，复制失败则保留原文件不删 */
function moveFile(fromAbs: string, toAbs: string): boolean {
  try {
    mkdirSync(dirname(toAbs), { recursive: true })
    renameSync(fromAbs, toAbs)
    return true
  } catch {
    try {
      copyFileSync(fromAbs, toAbs)
      const same = statSync(fromAbs).size === statSync(toAbs).size
      if (!same) return false
      unlinkSync(fromAbs)
      return true
    } catch {
      return false
    }
  }
}

function parseShotId(request: unknown): string | null {
  if (!request || typeof request !== 'object') return null
  const shot = (request as Record<string, unknown>)['shot']
  if (!shot || typeof shot !== 'object') return null
  const id = (shot as Record<string, unknown>)['id']
  return typeof id === 'string' ? id : null
}

/**
 * 把该段（或该镜头）除 keepGenerationId 之外的旧成片移进回收站。
 * 返回被移动的 { from, to } 列表，便于日志与测试。
 */
export function recycleSupersededVersions(input: {
  db: DatabaseSync
  projectPath: string
  /** 刚刚生成成功、需要保留在原目录的那一版 */
  keepGenerationId: string
  /** 该版的项目相对路径 */
  keepFile: string
}): { from: string; to: string }[] {
  const { db, projectPath, keepGenerationId, keepFile } = input
  const keepRow = db.prepare('SELECT segment_id, request FROM generation WHERE id = ?').get(keepGenerationId) as
    | { segment_id: string; request: string | null }
    | undefined
  if (!keepRow) return []

  const keepIsShot = parseShotId(keepRow.request ? safeJson(keepRow.request) : null) !== null
  const keepShotId = keepIsShot ? parseShotId(safeJson(keepRow.request ?? '')) : null

  const rows = db
    .prepare(
      "SELECT id, file, request FROM generation WHERE segment_id = ? AND id <> ? AND state = 'done' AND file IS NOT NULL"
    )
    .all(keepRow.segment_id, keepGenerationId) as { id: string; file: string; request: string | null }[]

  const moved: { from: string; to: string }[] = []
  const update = db.prepare('UPDATE generation SET file = ? WHERE id = ?')
  for (const row of rows) {
    const from = row.file
    // 已经是保留中的那一份 / 已在回收站 / 不在生成目录 → 跳过
    if (!from || from === keepFile) continue
    if (alreadyRecycled(from)) continue
    if (!from.startsWith('生成/') && !from.startsWith('生成\\')) continue
    // 段级与分镜镜头互不干扰：同类才回收
    const rowShotId = parseShotId(row.request ? safeJson(row.request) : null)
    const sameKind = keepIsShot ? rowShotId !== null && rowShotId === keepShotId : rowShotId === null
    if (!sameKind) continue

    const fromAbs = join(projectPath, from)
    if (!existsSync(fromAbs)) continue

    const to = uniqueRelPath(projectPath, `${RECYCLE_ROOT}/${dirname(from).replace(/\\/g, '/')}`, basename(from))
    const toAbs = join(projectPath, to)
    if (!moveFile(fromAbs, toAbs)) continue
    update.run(to, row.id)
    moved.push({ from, to })
  }
  return moved
}

function safeJson(text: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}
