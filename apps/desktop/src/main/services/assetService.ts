import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptStructuredSchema } from '@dc/contracts'
import { commitAll } from './workspaceService'

export type AssetKind = 'character' | 'scene' | 'prop' | 'generated'

export interface AssetImage {
  path: string
  sha256: string
  bytes: number
}

export interface AssetInfo {
  id: string
  kind: AssetKind
  name: string
  status: string
  images: AssetImage[]
}

export interface AssetService {
  list(input: { projectPath: string }): AssetInfo[]
  upsert(input: { projectPath: string; kind: AssetKind; name: string; filePath?: string }): AssetInfo
  bind(input: { projectPath: string; segmentNo: number; assetIds: string[] }): { segmentNo: number; cast: string[] }
  gap(input: { projectPath: string }): { segmentNo: number; reason: string }[]
  manifest(input: { projectPath: string; segmentNo: number }): {
    refs: { order: number; assetId: string; name: string; path: string; exists: boolean }[]
    warnings: string[]
  }
  consistency(input: { projectPath: string }): { issues: { level: string; code: string; message: string }[] }
}

function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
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
      images: row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : []
    }
  }

  return {
    list({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return []
      const rows = db.prepare('SELECT * FROM asset ORDER BY kind, name').all() as Record<string, unknown>[]
      return rows.map(rowToInfo)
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
      commitAll(projectPath, `[⑤资产] 更新: ${kind}/${name}${filePath ? `（${basename(filePath)}）` : ''}`)
      return { id, kind, name: name.trim(), status: images.length ? 'ready' : 'missing', images }
    },

    bind({ projectPath, segmentNo, assetIds }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const seg = db.prepare('SELECT id FROM segment WHERE no = ?').get(segmentNo) as { id: string } | undefined
      if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      for (const id of assetIds) {
        if (!db.prepare('SELECT id FROM asset WHERE id = ?').get(id)) {
          throw appError('validate', 'NOT_FOUND', `找不到资产：${id}`)
        }
      }
      db.prepare('UPDATE segment SET "cast" = ? WHERE id = ?').run(JSON.stringify(assetIds), seg.id)
      commitAll(projectPath, `[⑤资产] 绑定: 第 ${segmentNo} 段 ${assetIds.length} 个参考`)
      return { segmentNo, cast: assetIds }
    },

    manifest({ projectPath, segmentNo }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const seg = db.prepare('SELECT id, "cast" FROM segment WHERE no = ?').get(segmentNo) as
        | { id: string; cast: string | null }
        | undefined
      if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
      const cast = seg.cast ? (JSON.parse(seg.cast) as string[]) : []
      const warnings: string[] = []
      if (cast.length > 9) warnings.push(`参考图 ${cast.length} 张，超过 9 张上限，多余会被忽略`)
      if (cast.length === 0) warnings.push('本段未绑定参考图')
      const refs = cast.map((id, i) => {
        const a = db.prepare('SELECT name, images FROM asset WHERE id = ?').get(id) as
          | { name: string; images: string | null }
          | undefined
        const images = a?.images ? (JSON.parse(a.images) as { path: string }[]) : []
        const rel = images[0]?.path ?? ''
        const exists = rel ? existsSync(join(projectPath, rel)) : false
        if (!exists) warnings.push(`@图片${i + 1} 缺图：${a?.name ?? id}`)
        return { order: i + 1, assetId: id, name: a?.name ?? id, path: rel, exists }
      })
      return { refs, warnings }
    },

    consistency({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as
        | { structured: string }
        | undefined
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
      const segs = db.prepare('SELECT no, "cast" FROM segment ORDER BY no').all() as { no: number; cast: string | null }[]
      const gaps: { segmentNo: number; reason: string }[] = []
      for (const s of segs) {
        const cast = s.cast ? (JSON.parse(s.cast) as string[]) : []
        if (cast.length === 0) {
          gaps.push({ segmentNo: s.no, reason: '未绑定参考图' })
          continue
        }
        for (const id of cast) {
          const a = db.prepare('SELECT images FROM asset WHERE id = ?').get(id) as { images: string | null } | undefined
          const images = a?.images ? (JSON.parse(a.images) as AssetImage[]) : []
          if (!images.length) gaps.push({ segmentNo: s.no, reason: `参考资产无图：${id}` })
        }
      }
      return gaps
    }
  }
}
