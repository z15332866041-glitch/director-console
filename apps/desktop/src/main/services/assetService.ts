import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { commitAll } from './workspaceService'

export type AssetKind = 'character' | 'scene' | 'prop'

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
