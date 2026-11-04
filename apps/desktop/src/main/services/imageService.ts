import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { commitAll } from './workspaceService'

export interface ImageGenProvider {
  id: string
  generate(req: { prompt: string; references?: string[]; size?: string }): Promise<
    { ok: true; data: { bytes: Buffer; mime: string } } | { ok: false; error: unknown }
  >
}

export interface ImageService {
  generate(input: {
    projectPath: string
    prompt: string
    segmentNo?: number
    provider: ImageGenProvider
  }): Promise<{ assetId: string; path: string; sha256: string; references: number }>
}

export function createImageService(deps: {
  getDb: (path: string) => DatabaseSync | null
  onUsage?: (info: { projectPath: string; assetId: string; provider: string; references: number }) => void
}): ImageService {
  return {
    async generate({ projectPath, prompt, segmentNo, provider }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!prompt.trim()) throw appError('validate', 'VALIDATION', '提示词不能为空')
      const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!project) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')

      const references: string[] = []
      if (segmentNo) {
        const seg = db.prepare('SELECT id, "cast" FROM segment WHERE no = ?').get(segmentNo) as
          | { id: string; cast: string | null }
          | undefined
        if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
        const cast = seg.cast ? (JSON.parse(seg.cast) as string[]) : []
        for (const id of cast) {
          const a = db.prepare('SELECT images FROM asset WHERE id = ?').get(id) as { images: string | null } | undefined
          const images = a?.images ? (JSON.parse(a.images) as { path: string }[]) : []
          const first = images[0]
          if (first) references.push(join(projectPath, first.path))
        }
      }

      const result = await provider.generate({ prompt, references })
      if (!result.ok) throw result.error

      const sha = createHash('sha256').update(result.data.bytes).digest('hex')
      const dir = join(projectPath, '资产', 'generated')
      mkdirSync(dir, { recursive: true })
      const ext = result.data.mime === 'image/jpeg' ? '.jpg' : '.png'
      const file = join(dir, `${sha.slice(0, 8)}${ext}`)
      writeFileSync(file, result.data.bytes)

      const id = randomUUID()
      const rel = file.slice(projectPath.length + 1).replace(/\\/g, '/')
      db.prepare(
        'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(
        id,
        project.id,
        'generated',
        `生成-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '')}`,
        JSON.stringify([]),
        JSON.stringify([{ path: rel, sha256: sha, bytes: result.data.bytes.length }]),
        JSON.stringify({ prompt, provider: provider.id, references: references.length }),
        'ready'
      )
      commitAll(projectPath, `[⑤资产] 生成: ${rel}（参考 ${references.length}）`)
      deps.onUsage?.({ projectPath, assetId: id, provider: provider.id, references: references.length })
      return { assetId: id, path: rel, sha256: sha, references: references.length }
    }
  }
}
