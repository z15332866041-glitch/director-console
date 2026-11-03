import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, relative } from 'node:path'

const MEDIA_DIRS = ['视频素材输出', '素材']
const VIDEO = new Set(['.mp4', '.mov', '.mkv', '.webm'])
const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const AUDIO = new Set(['.wav', '.mp3', '.flac', '.m4a'])

export interface MediaEntry {
  file: string
  sha256: string
  bytes: number
  kind: 'video' | 'image' | 'audio' | 'other'
  source: 'generated' | 'imported' | 'manual'
  capturedAt: string
}

function kindOf(ext: string): MediaEntry['kind'] {
  if (VIDEO.has(ext)) return 'video'
  if (IMAGE.has(ext)) return 'image'
  if (AUDIO.has(ext)) return 'audio'
  return 'other'
}

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else out.push(full)
  }
}

export function refreshMediaManifest(projectPath: string, now = new Date().toISOString()): MediaEntry[] {
  const files: string[] = []
  for (const d of MEDIA_DIRS) walk(join(projectPath, d), files)
  const entries: MediaEntry[] = files
    .map((full) => {
      const buf = readFileSync(full)
      const rel = relative(projectPath, full).replaceAll('\\', '/')
      const kind = kindOf(extname(full).toLowerCase())
      return {
        file: rel,
        sha256: createHash('sha256').update(buf).digest('hex'),
        bytes: buf.byteLength,
        kind,
        source: rel.startsWith('素材/导入/') ? ('imported' as const) : ('manual' as const),
        capturedAt: now
      }
    })
    .sort((a, b) => a.file.localeCompare(b.file))
  writeFileSync(join(projectPath, '报告', '媒体清单.json'), JSON.stringify(entries, null, 2), 'utf-8')
  return entries
}
