import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptStructuredSchema } from '@dc/contracts'
import type { ScriptDoc, ScriptStructured } from '@dc/contracts'
import { commitAll } from './workspaceService'
import { parseScript, parseText } from './scriptParser'
import { extOf, extractDocxText, extractPdfText } from './scriptExtract'

export interface ScriptService {
  importScript(input: { projectPath: string; sourcePath: string }): Promise<{
    doc: ScriptDoc
    structured: ScriptStructured
    encoding: string
  }>
  get(input: { projectPath: string }): ScriptDoc | null
}

export function createScriptService(deps: { getDb: (path: string) => DatabaseSync | null }): ScriptService {
  return {
    async importScript({ projectPath, sourcePath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!existsSync(sourcePath)) throw appError('validate', 'NOT_FOUND', `源文件不存在：${sourcePath}`)

      const buf = readFileSync(sourcePath)
      const ext = extOf(sourcePath)
      let structured: ScriptStructured
      let encoding: string
      if (ext === '.docx') {
        structured = parseText(await extractDocxText(buf))
        encoding = 'docx'
      } else if (ext === '.pdf') {
        structured = parseText(await extractPdfText(buf))
        encoding = 'pdf'
      } else if (ext === '.txt' || ext === '.md' || ext === '.markdown' || ext === '') {
        const parsed = parseScript(buf)
        structured = parsed.structured
        encoding = parsed.encoding
      } else {
        throw appError('validate', 'VALIDATION', `不支持的文件类型：${ext}（支持 txt/md/docx/pdf）`)
      }
      const projectRow = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
      if (!projectRow) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')

      const importDir = join(projectPath, '剧本', '导入')
      mkdirSync(importDir, { recursive: true })
      const safeName = basename(sourcePath).replace(/[<>:"/\\|?*]/g, '_')
      writeFileSync(join(importDir, safeName), buf)
      writeFileSync(join(projectPath, '剧本', '正文.md'), structured.raw, 'utf-8')

      const doc: ScriptDoc = {
        id: randomUUID(),
        projectId: projectRow.id,
        srcPath: sourcePath,
        kind: 'prose',
        structured
      }
      db.prepare(
        'INSERT INTO script_doc (id, project_id, src_path, kind, structured) VALUES (?, ?, ?, ?, ?)'
      ).run(doc.id, doc.projectId, doc.srcPath, doc.kind, JSON.stringify(structured))

      commitAll(projectPath, `[②剧本] 导入: ${safeName}（${encoding}，${structured.stats.scenes} 场）`)
      return { doc, structured, encoding }
    },

    get({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) return null
      const row = db
        .prepare('SELECT id, project_id, src_path, kind, structured FROM script_doc ORDER BY rowid DESC LIMIT 1')
        .get() as Record<string, unknown> | undefined
      if (!row) return null
      const parsed = ScriptStructuredSchema.safeParse(JSON.parse(String(row['structured'] ?? 'null')))
      return {
        id: String(row['id']),
        projectId: String(row['project_id']),
        srcPath: String(row['src_path']),
        kind: 'prose',
        structured: parsed.success ? parsed.data : null
      } as unknown as ScriptDoc
    }
  }
}
