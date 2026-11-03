import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError } from '@dc/contracts'
import { renderPrompt } from '@dc/core'
import { commitAll } from './workspaceService'

export interface StyleInfo {
  id: string
  displayName: string
  version: string
  model?: string
}

export interface PromptService {
  listStyles(): StyleInfo[]
  render(input: { projectPath: string; styleId: string }): { files: string[]; segments: { no: number; text: string }[] }
}

interface ShotRow {
  no: number
  dur_sec: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
}

export function createPromptService(deps: {
  getDb: (path: string) => DatabaseSync | null
  templatesDir: string
}): PromptService {
  function styleDir(styleId: string): string {
    if (!/^[a-z0-9.-]+$/i.test(styleId)) throw appError('validate', 'VALIDATION', '模板 id 非法')
    const dir = join(deps.templatesDir, styleId)
    if (!existsSync(join(dir, 'template.md')) || !existsSync(join(dir, 'meta.json'))) {
      throw appError('validate', 'NOT_FOUND', `找不到模板：${styleId}`)
    }
    return dir
  }

  return {
    listStyles() {
      if (!existsSync(deps.templatesDir)) return []
      return readdirSync(deps.templatesDir)
        .filter((name) => existsSync(join(deps.templatesDir, name, 'template.md')))
        .map((id) => {
          const meta = JSON.parse(readFileSync(join(deps.templatesDir, id, 'meta.json'), 'utf-8')) as Record<string, unknown>
          return {
            id,
            displayName: String(meta['displayName'] ?? id),
            version: String(meta['version'] ?? '?'),
            ...(meta['model'] ? { model: String(meta['model']) } : {})
          }
        })
    },

    render({ projectPath, styleId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const project = db.prepare('SELECT aspect, fps FROM project LIMIT 1').get() as
        | { aspect: string | null; fps: number | null }
        | undefined
      if (!project) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')

      const dir = styleDir(styleId)
      const body = readFileSync(join(dir, 'template.md'), 'utf-8')
      const segs = db.prepare('SELECT * FROM segment ORDER BY no').all() as Record<string, unknown>[]
      if (segs.length === 0) throw appError('validate', 'VALIDATION', '还没有分镜，先到分镜页生成')

      const files: string[] = []
      const segments: { no: number; text: string }[] = []
      const outDir = join(projectPath, '提示词')
      mkdirSync(outDir, { recursive: true })

      for (const seg of segs) {
        const shots = db.prepare('SELECT * FROM shot WHERE segment_id = ? ORDER BY no').all(String(seg['id'])) as unknown as ShotRow[]
        let cursor = 0
        const shotList = shots
          .map((s, i) => {
            const start = cursor
            cursor += Number(s.dur_sec)
            return `${i + 1}. ${start.toFixed(1)}–${cursor.toFixed(1)}s｜${s.size ?? '中景'}｜${s.visual}｜${s.camera ?? '固定'}`
          })
          .join('\n')
        const dialogueLines =
          shots
            .filter((s) => s.line)
            .map((s) => `镜${s.no} ${s.speaker ?? '未知'}：${s.line}（开口）`)
            .join('\n') || '（本段无台词）'

        const rendered = renderPrompt(body, {
          aspect: project.aspect ?? '9:16',
          refImages: '（本段未绑定参考图；按上传顺序编号）',
          durationSec: String(seg['requested_sec']),
          contentSec: Number(seg['content_sec']).toFixed(2),
          leadInSec: String(seg['lead_in_sec'] ?? 0.5),
          tailOutSec: String(seg['tail_out_sec'] ?? 0.5),
          shotList,
          dialogueLines,
          styleNotes: ''
        })
        if (rendered.missing.length) {
          throw appError('validate', 'VALIDATION', `模板缺少变量：${rendered.missing.join(', ')}`)
        }

        const no = Number(seg['no'])
        const file = join(outDir, `段-${String(no).padStart(3, '0')}.md`)
        writeFileSync(file, rendered.text, 'utf-8')
        files.push(file)
        segments.push({ no, text: rendered.text })
      }

      commitAll(projectPath, `[④提示词] 渲染: ${styleId}，${segments.length} 段`)
      return { files, segments }
    }
  }
}
