import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, ScriptExtractionSchema, ScriptStructuredSchema } from '@dc/contracts'
import type { LlmRequest, Result, ScriptDoc, ScriptExtraction, ScriptStructured } from '@dc/contracts'
import { commitAll } from './workspaceService'
import { applyExtractedCharacters } from './characterService'
import { syncExtractionAssets } from './extractionAssetSync'
import { decodeText, detectEpisodeSections, parseText } from './scriptParser'
import type { EpisodeSection } from './scriptParser'
import { currentProjectId, ensureEpisode, resolveEpisode, updateEpisode } from './episodeService'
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

/** 导入拆分预览的一行（供 UI 确认）。 */
export interface ScriptImportEpisode {
  no: number
  title: string
  chars: number
}

export interface ScriptImportResult {
  /** 多集「待确认」时只返回预览，不落库，因此为 null */
  doc: ScriptDoc | null
  /** 整段文本的结构化结果：旧前端仍按 structured 渲染，不破坏现状 */
  structured: ScriptStructured
  encoding: string
  episodes: ScriptImportEpisode[]
  /** 文本大纲预览（集标题 + 字数 + 开头几行） */
  preview: string
  /** true = 已识别出多集，等待 confirm 才写库 */
  needsConfirm: boolean
}

export interface ScriptService {
  importScript(input: {
    projectPath: string
    sourcePath: string
    /** 多集拆分时：true 才真正写 episode + script_doc；否则只返回预览 */
    confirm?: boolean
    /** 可选集：不传时落到默认集（第 1 集） */
    episodeId?: string
  }): Promise<ScriptImportResult>
  get(input: { projectPath: string; episodeId?: string }): ScriptDoc | null
  extract(input: { projectPath: string; episodeId?: string; llm: LlmLike }): Promise<ScriptExtraction>
  saveExtraction(input: {
    projectPath: string
    episodeId?: string
    extraction: ScriptExtraction
  }): ScriptExtraction
}

/** 集级剧本行：占位行 structured 为 NULL，读剧本时必须过滤。 */
function latestScriptRow(
  db: DatabaseSync,
  episodeId: string,
  columns = 'id, structured'
): Record<string, unknown> | undefined {
  return db
    .prepare(
      `SELECT ${columns} FROM script_doc
       WHERE (episode_id = ? OR episode_id IS NULL) AND structured IS NOT NULL
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(episodeId) as Record<string, unknown> | undefined
}

function upsertScriptDoc(
  db: DatabaseSync,
  projectId: string,
  episodeId: string,
  srcPath: string,
  structured: ScriptStructured
): string {
  const existing = db
    .prepare('SELECT id FROM script_doc WHERE episode_id = ? ORDER BY rowid DESC LIMIT 1')
    .get(episodeId) as { id: string } | undefined
  if (existing) {
    db.prepare("UPDATE script_doc SET src_path = ?, kind = 'prose', structured = ? WHERE id = ?").run(
      srcPath,
      JSON.stringify(structured),
      existing.id
    )
    return existing.id
  }
  const id = randomUUID()
  db.prepare(
    'INSERT INTO script_doc (id, project_id, episode_id, src_path, kind, structured) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, projectId, episodeId, srcPath, 'prose', JSON.stringify(structured))
  return id
}

function buildSplitPreview(sections: EpisodeSection[]): string {
  return sections
    .map((section) => {
      const head = section.text.split('\n').slice(0, 2).join('\n').slice(0, 120)
      return `【${section.title}】${section.text.length} 字\n${head}`
    })
    .join('\n\n')
}

export function createScriptService(deps: { getDb: (path: string) => DatabaseSync | null }): ScriptService {
  async function readSource(sourcePath: string): Promise<{ buf: Buffer; text: string; encoding: string }> {
    const buf = readFileSync(sourcePath)
    const ext = extOf(sourcePath)
    if (ext === '.docx') return { buf, text: await extractDocxText(buf), encoding: 'docx' }
    if (ext === '.pdf') return { buf, text: await extractPdfText(buf), encoding: 'pdf' }
    if (ext === '.txt' || ext === '.md' || ext === '.markdown' || ext === '') {
      const decoded = decodeText(buf)
      return { buf, text: decoded.text, encoding: decoded.encoding }
    }
    throw appError('validate', 'VALIDATION', `不支持的文件类型：${ext}（支持 txt/md/docx/pdf）`)
  }

  return {
    async importScript({ projectPath, sourcePath, confirm, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!existsSync(sourcePath)) throw appError('validate', 'NOT_FOUND', `源文件不存在：${sourcePath}`)

      const { buf, text, encoding } = await readSource(sourcePath)
      // 整段结构化：单集导入直接用；多集时也返回给旧前端渲染，避免拿不到 structured
      const structured = parseText(text)
      const projectId = currentProjectId(db)
      if (!projectId) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')

      const sections = detectEpisodeSections(text)
      const split = sections.length >= 2
      const safeName = basename(sourcePath).replace(/[<>:"/\\|?*]/g, '_')

      if (split) {
        const episodes: ScriptImportEpisode[] = sections.map((s) => ({
          no: s.no,
          title: s.title,
          chars: s.text.length
        }))
        const preview = buildSplitPreview(sections)
        // 预览确认阶段：不写库、不落盘，保证确认前项目状态不变
        if (!confirm) {
          return { doc: null, structured, encoding, episodes, preview, needsConfirm: true }
        }

        const importDir = join(projectPath, '剧本', '导入')
        mkdirSync(importDir, { recursive: true })
        writeFileSync(join(importDir, safeName), buf)

        const written: { doc: ScriptDoc; structured: ScriptStructured }[] = []
        db.exec('BEGIN')
        try {
          for (const section of sections) {
            const episode = ensureEpisode(db, projectId, section.no, section.title, sourcePath)
            const sectionStructured = parseText(section.text)
            const docId = upsertScriptDoc(db, projectId, episode.id, sourcePath, sectionStructured)
            const updated = updateEpisode(db, episode.id, { status: 'scripted', sourcePath }) ?? episode
            written.push({
              doc: {
                id: docId,
                projectId,
                srcPath: sourcePath,
                kind: 'prose',
                structured: sectionStructured
              },
              structured: sectionStructured
            })
            // 用更新后的集号/标题回填预览（ensureEpisode 可能复用已有集）
            const target = episodes.find((e) => e.no === section.no)
            if (target) {
              target.no = updated.no
              target.title = updated.title
              target.chars = sectionStructured.stats.chars
            }
          }
          db.exec('COMMIT')
        } catch (e) {
          db.exec('ROLLBACK')
          throw e
        }

        writeFileSync(join(projectPath, '剧本', '正文.md'), structured.raw, 'utf-8')
        writeFileSync(
          join(projectPath, '剧本', '结构化.json'),
          JSON.stringify(written[0]!.structured, null, 2),
          'utf-8'
        )
        const episodeDir = join(projectPath, '剧本', '集')
        mkdirSync(episodeDir, { recursive: true })
        // 每集正文留档（标题行保留在正文里）
        for (const section of sections) {
          writeFileSync(
            join(episodeDir, `第${String(section.no).padStart(2, '0')}集.md`),
            parseText(section.text).raw,
            'utf-8'
          )
        }
        commitAll(
          projectPath,
          `[②剧本] 拆分导入: ${written.length} 集（${encoding}，${structured.stats.chars} 字）`
        )
        return {
          doc: written[0]!.doc,
          structured: written[0]!.structured,
          encoding,
          episodes,
          preview,
          needsConfirm: false
        }
      }

      // 无分集标记（或只有一个集标题）→ 保持现状：单集导入到默认集
      const episode = resolveEpisode(db, episodeId)
      if (!episode) throw appError('local', 'DB_CORRUPTED', '项目缺少集记录')
      const importDir = join(projectPath, '剧本', '导入')
      mkdirSync(importDir, { recursive: true })
      writeFileSync(join(importDir, safeName), buf)
      writeFileSync(join(projectPath, '剧本', '正文.md'), structured.raw, 'utf-8')
      writeFileSync(join(projectPath, '剧本', '结构化.json'), JSON.stringify(structured, null, 2), 'utf-8')

      const docId = upsertScriptDoc(db, projectId, episode.id, sourcePath, structured)
      // 唯一一个集标题且集号对得上时，顺便把默认集标题改成剧本里的标题
      const marker = sections.length === 1 ? sections[0] : undefined
      const renamed = marker && marker.no === episode.no ? marker.title : undefined
      const updated = updateEpisode(db, episode.id, {
        status: 'scripted',
        sourcePath,
        ...(renamed ? { title: renamed } : {})
      })

      commitAll(projectPath, `[②剧本] 导入: ${safeName}（${encoding}，${structured.stats.scenes} 场）`)
      return {
        doc: {
          id: docId,
          projectId,
          srcPath: sourcePath,
          kind: 'prose',
          structured
        },
        structured,
        encoding,
        episodes: [
          {
            no: updated?.no ?? episode.no,
            title: updated?.title ?? renamed ?? episode.title,
            chars: structured.stats.chars
          }
        ],
        preview: text.slice(0, 200),
        needsConfirm: false
      }
    },

    async extract({ projectPath, episodeId, llm }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const episode = resolveEpisode(db, episodeId)
      const row = episode ? latestScriptRow(db, episode.id) : undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '该集还没有导入剧本')
      const structured = ScriptStructuredSchema.parse(JSON.parse(String(row['structured'])))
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
      db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(merged), String(row['id']))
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

    saveExtraction({ projectPath, episodeId, extraction }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const episode = resolveEpisode(db, episodeId)
      const row = episode ? latestScriptRow(db, episode.id) : undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '该集还没有导入剧本')
      const parsed = fillMissingScenePrompts(
        normalizeExtractionScenes(normalizeExtractionAppearance(ScriptExtractionSchema.parse(extraction)))
      )
      const structured = ScriptStructuredSchema.parse(JSON.parse(String(row['structured'])))
      const merged: ScriptStructured = { ...structured, extraction: parsed }
      db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(merged), String(row['id']))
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

    get({ projectPath, episodeId }) {
      const db = deps.getDb(projectPath)
      if (!db) return null
      const episode = resolveEpisode(db, episodeId)
      if (!episode) return null
      const row = latestScriptRow(db, episode.id, 'id, project_id, src_path, kind, structured')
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
