import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptExtractionSchema, ScriptStructuredSchema } from '@dc/contracts'
import type { LlmRequest, Result, ScriptDoc, ScriptExtraction, ScriptStructured } from '@dc/contracts'
import { commitAll } from './workspaceService'
import { applyExtractedCharacters } from './characterService'
import { syncExtractionAssets } from './extractionAssetSync'
import { parseScript, parseText } from './scriptParser'
import {
  buildExtractionRequest,
  fillMissingScenePrompts,
  normalizeExtractionAppearance,
  normalizeExtractionScenes,
  parseDialogueFallback,
  parseExtraction
} from './scriptStructure'
import { extOf, extractDocxText, extractPdfText } from './scriptExtract'
import { formatStorySetting, hasStorySettingContent, writeStorySetting } from './storySetting'

export interface LlmLike {
  completeJson<T>(req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>>
  complete?(req: LlmRequest): Promise<Result<string>>
}

export interface ScriptService {
  importScript(input: { projectPath: string; sourcePath: string }): Promise<{
    doc: ScriptDoc
    structured: ScriptStructured
    encoding: string
  }>
  get(input: { projectPath: string }): ScriptDoc | null
  extract(input: { projectPath: string; llm: LlmLike }): Promise<ScriptExtraction>
  saveExtraction(input: { projectPath: string; extraction: ScriptExtraction }): ScriptExtraction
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
      writeFileSync(join(projectPath, '剧本', '结构化.json'), JSON.stringify(structured, null, 2), 'utf-8')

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

    async extract({ projectPath, llm }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db
        .prepare('SELECT id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1')
        .get() as { id: string; structured: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '还没有导入剧本')
      const structured = ScriptStructuredSchema.parse(JSON.parse(row.structured))
      const request = buildExtractionRequest(structured)
      const result = await llm.completeJson(request, parseExtraction)
      if (!result.ok) throw result.error
      const extraction = fillMissingScenePrompts(normalizeExtractionScenes(result.data))
      if (extraction.dialogue.length === 0) {
        const fallback = parseDialogueFallback(structured)
        if (fallback.length > 0) {
          extraction.dialogue = fallback as typeof extraction.dialogue
          extraction.suggestions = [
            ...extraction.suggestions,
            `LLM 未返回台词，已用程序兜底抽取 ${fallback.length} 条，请核对说话人与断句`
          ]
        }
      }
      // 抽取时推断出的年代/国家/地域绑定为项目级设定，生图与角色外形都引用它
      if (hasStorySettingContent(extraction.setting)) writeStorySetting(db, extraction.setting)
      const merged: ScriptStructured = { ...structured, extraction }
      db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(merged), row.id)
      writeFileSync(join(projectPath, '剧本', '结构化.json'), JSON.stringify(merged, null, 2), 'utf-8')
      // 抽取即把外形提示词写进角色表，角色库能直接看到并继续手改
      const appearanceWritten = applyExtractedCharacters(db, extraction.characters)
      // 场景/道具提示词同步到资产表：只写 features.prompt，不生成图片
      const assetSync = syncExtractionAssets(db, extraction)
      commitAll(
        projectPath,
        `[②剧本] 结构化: ${extraction.docType}，设定 ${formatStorySetting(extraction.setting)}，角色 ${extraction.characters.length} / 场景 ${extraction.scenes.length} / 道具 ${extraction.props?.length ?? 0} / 台词 ${extraction.dialogue.length}（外形 ${appearanceWritten}，场景资产 ${assetSync.scenes}，道具资产 ${assetSync.props}，夜图 ${assetSync.nightVariants}）`
      )
      return extraction
    },

    saveExtraction({ projectPath, extraction }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db
        .prepare('SELECT id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1')
        .get() as { id: string; structured: string } | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '还没有导入剧本')
      const parsed = fillMissingScenePrompts(
        normalizeExtractionScenes(normalizeExtractionAppearance(ScriptExtractionSchema.parse(extraction)))
      )
      const structured = ScriptStructuredSchema.parse(JSON.parse(row.structured))
      const merged: ScriptStructured = { ...structured, extraction: parsed }
      db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(merged), row.id)
      writeFileSync(join(projectPath, '剧本', '结构化.json'), JSON.stringify(merged, null, 2), 'utf-8')
      // 保存抽取结果时同步项目级故事设定，角色页改完设定后续生图立即生效
      if (hasStorySettingContent(parsed.setting)) writeStorySetting(db, parsed.setting)
      // 角色表同步：已有角色只补别名/外形，不覆盖用户选的重要度
      const appearanceWritten = applyExtractedCharacters(db, parsed.characters)
      const assetSync = syncExtractionAssets(db, parsed)
      commitAll(
        projectPath,
        `[②剧本] 编辑: 设定 ${formatStorySetting(parsed.setting)}，角色 ${parsed.characters.length} / 场景 ${parsed.scenes.length} / 道具 ${parsed.props?.length ?? 0} / 台词 ${parsed.dialogue.length}（外形 ${appearanceWritten}，场景资产 ${assetSync.scenes}，道具资产 ${assetSync.props}，夜图 ${assetSync.nightVariants}）`
      )
      return parsed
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
