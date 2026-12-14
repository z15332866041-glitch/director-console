import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  DEFAULT_EPISODE_DURATION_PRESET,
  appError,
  episodeDurationPresetOrDefault,
  ScriptExtractionSchema,
  ScriptStructuredSchema
} from '@dc/contracts'
import type {
  EpisodeDurationPreset,
  LlmRequest,
  Result,
  ScriptDoc,
  ScriptExtraction,
  ScriptPaceMode,
  ScriptStructured
} from '@dc/contracts'
import { buildEpisodeSplitRequest, parseEpisodeSplitResult } from './scriptAutoSplit'
import { applyExtractedCharacters } from './characterService'
import { collectExistingAssetNamesForPrompt, syncExtractionAssets } from './extractionAssetSync'
import { decodeText, detectEpisodeSections, parseText } from './scriptParser'
import type { EpisodeSection } from './scriptParser'
import { currentProjectId, ensureEpisode, resolveEpisode, updateEpisode } from './episodeService'
import {
  buildExtractionRequest,
  ensureExtractionScenes,
  fillMissingScenePrompts,
  normalizeExtractionAppearance,
  normalizeExtractionScenes,
  normalizeSceneAssignments,
  parseDialogueFallback,
  parseExtraction
} from './scriptStructure'
import { extOf, extractDocxText, extractPdfText } from './scriptExtract'
import { hasStorySettingContent, writeStorySetting } from './storySetting'

export interface LlmLike {
  completeJson<T>(req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>>
  complete?(req: LlmRequest): Promise<Result<string>>
}

/** 导入拆分预览的一行（供 UI 确认；text 用于确认落库时原样回传）。 */
export interface ScriptImportEpisode {
  no: number
  title: string
  chars: number
  /** 该集正文（含集标题行）；确认时 importEpisodesConfirm 直接接收 */
  text: string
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

/** 导入确认落库的入参：一条 = 一集。 */
export interface EpisodeImportInput {
  projectPath: string
  episodes: { no: number; title: string; text: string }[]
  /** 原始文件路径（可空；只记录来源，不重复读文件） */
  sourcePath?: string
  /** 来源编码（确认后写审计日志用） */
  encoding?: string
}

export interface EpisodeImportOutcome {
  episodes: { id: string; no: number; title: string; chars: number }[]
}

export interface ScriptAutoSplitOutcome {
  episodes: {
    no: number
    title: string
    chars: number
    text: string
    summary?: string
    hook?: string
  }[]
  notes: string[]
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
  /** 确认导入：按集号幂等写入 episode + script_doc + 剧本/集/第NN集.md */
  importEpisodesConfirm(input: EpisodeImportInput): EpisodeImportOutcome
  /** 长剧本 AI 精炼去水 + 按冲突钩子智能分集（返回预览，用户确认后走 importEpisodesConfirm 落库） */
  autoSplitEpisodes(input: {
    projectPath: string
    episodeId?: string
    durationPreset?: EpisodeDurationPreset
    llm: LlmLike
  }): Promise<ScriptAutoSplitOutcome>
  get(input: { projectPath: string; episodeId?: string }): ScriptDoc | null
  extract(input: {
    projectPath: string
    episodeId?: string
    paceMode?: ScriptPaceMode
    durationPreset?: EpisodeDurationPreset
    llm: LlmLike
  }): Promise<ScriptExtraction>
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

interface EpisodeWriteResult {
  rows: EpisodeImportOutcome['episodes']
  docs: { docId: string; structured: ScriptStructured }[]
}

/**
 * 按集落库的唯一入口（拆分导入确认 / 直接确认导入共用）：
 * - 集号必须唯一且为正整数；重复集号按「更新」处理（ensureEpisode + upsertScriptDoc 都不会插入重复行）；
 * - 只有 pending 的集才推进到 scripted，重复确认不会把已出分镜/已交付的集打回；
 * - 统一包一个事务，DB 提交后再落 剧本/集/第NN集.md，避免出现半套数据。
 */
function writeEpisodeDocs(
  db: DatabaseSync,
  projectPath: string,
  projectId: string,
  items: { no: number; title: string; text: string }[],
  sourcePath: string | null
): EpisodeWriteResult {
  if (items.length === 0) throw appError('validate', 'VALIDATION', '没有可确认的集')
  const seen = new Set<number>()
  for (const item of items) {
    if (!Number.isInteger(item.no) || item.no < 1) {
      throw appError('validate', 'VALIDATION', `集号必须是正整数：${String(item.no)}`)
    }
    if (seen.has(item.no)) {
      throw appError(
        'validate',
        'VALIDATION',
        `集号重复：第 ${item.no} 集；同一批里每集只能出现一次，合并后的集号不能与其它集冲突`
      )
    }
    if (!item.text.trim()) {
      throw appError('validate', 'VALIDATION', `第 ${item.no} 集正文为空，不能导入`)
    }
    seen.add(item.no)
  }

  const result: EpisodeWriteResult = { rows: [], docs: [] }
  db.exec('BEGIN')
  try {
    for (const item of items) {
      let episode = ensureEpisode(db, projectId, item.no, item.title, sourcePath ?? undefined)
      const status = db.prepare('SELECT status FROM episode WHERE id = ?').get(episode.id) as
        | { status: string }
        | undefined
      if (status?.status === 'pending') {
        episode = updateEpisode(db, episode.id, { status: 'scripted' }) ?? episode
      }
      const structured = parseText(item.text)
      // 确认时不带 sourcePath（例如二次确认）→ 保留该集原有的来源路径，不覆盖成空
      const existingSrc = db
        .prepare('SELECT src_path FROM script_doc WHERE episode_id = ? ORDER BY rowid DESC LIMIT 1')
        .get(episode.id) as { src_path: string } | undefined
      const srcPath = sourcePath ?? existingSrc?.src_path ?? ''
      const docId = upsertScriptDoc(db, projectId, episode.id, srcPath, structured)
      result.rows.push({ id: episode.id, no: episode.no, title: episode.title, chars: structured.stats.chars })
      result.docs.push({ docId, structured })
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }

  // 每集正文留档：确认后直接能看到「剧本/集/第NN集.md」
  const episodeDir = join(projectPath, '剧本', '集')
  mkdirSync(episodeDir, { recursive: true })
  for (let i = 0; i < items.length; i++) {
    const row = result.rows[i]!
    writeFileSync(join(episodeDir, `第${String(row.no).padStart(2, '0')}集.md`), parseText(items[i]!.text).raw, 'utf-8')
  }
  return result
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
          chars: s.text.length,
          text: s.text
        }))
        const preview = buildSplitPreview(sections)
        // 预览确认阶段：不写库、不落盘，保证确认前项目状态不变
        if (!confirm) {
          return { doc: null, structured, encoding, episodes, preview, needsConfirm: true }
        }

        const importDir = join(projectPath, '剧本', '导入')
        mkdirSync(importDir, { recursive: true })
        writeFileSync(join(importDir, safeName), buf)

        const result = writeEpisodeDocs(
          db,
          projectPath,
          projectId,
          sections.map((s) => ({ no: s.no, title: s.title, text: s.text })),
          sourcePath
        )
        // 用回填后的集号/标题/字数刷新预览（ensureEpisode 可能复用已有集）
        for (const row of result.rows) {
          const target = episodes.find((e) => e.no === row.no)
          if (target) {
            target.no = row.no
            target.title = row.title
            target.chars = row.chars
          }
        }
        const written = result.docs.map((item) => ({
          doc: {
            id: item.docId,
            projectId,
            srcPath: sourcePath,
            kind: 'prose' as const,
            structured: item.structured
          },
          structured: item.structured
        }))

        writeFileSync(join(projectPath, '剧本', '正文.md'), structured.raw, 'utf-8')
        writeFileSync(
          join(projectPath, '剧本', '结构化.json'),
          JSON.stringify(written[0]!.structured, null, 2),
          'utf-8'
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
            chars: structured.stats.chars,
            text
          }
        ],
        preview: text.slice(0, 200),
        needsConfirm: false
      }
    },

    importEpisodesConfirm({ projectPath, episodes, sourcePath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const projectId = currentProjectId(db)
      if (!projectId) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
      // 标题空时按集号兜底；正文解析与拆分导入共用 parseText，保证字数/场次口径一致
      const items = episodes.map((item) => ({
        no: item.no,
        title: item.title.trim() || `第 ${item.no} 集`,
        text: item.text
      }))
      const result = writeEpisodeDocs(db, projectPath, projectId, items, sourcePath ?? null)
      return { episodes: result.rows }
    },

    async autoSplitEpisodes({ projectPath, episodeId, durationPreset, llm }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const episode = resolveEpisode(db, episodeId)
      const row = episode ? latestScriptRow(db, episode.id) : undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '该集还没有导入剧本')
      const structured = ScriptStructuredSchema.parse(JSON.parse(String(row['structured'])))
      const raw = structured.raw.trim()
      if (!raw) throw appError('validate', 'VALIDATION', '当前剧本正文为空，无法分集')
      const resolvedDuration = episodeDurationPresetOrDefault(durationPreset ?? DEFAULT_EPISODE_DURATION_PRESET)
      const result = await llm.completeJson(buildEpisodeSplitRequest(raw, resolvedDuration), parseEpisodeSplitResult)
      if (!result.ok) throw result.error
      return {
        episodes: result.data.episodes.map((ep) => ({
          no: ep.no,
          title: ep.title,
          chars: ep.text.length,
          text: ep.text,
          ...(ep.summary ? { summary: ep.summary } : {}),
          ...(ep.hook ? { hook: ep.hook } : {})
        })),
        notes: result.data.notes
      }
    },

    async extract({ projectPath, episodeId, paceMode, durationPreset, llm }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const episode = resolveEpisode(db, episodeId)
      const row = episode ? latestScriptRow(db, episode.id) : undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '该集还没有导入剧本')
      const structured = ScriptStructuredSchema.parse(JSON.parse(String(row['structured'])))
      const resolvedPaceMode: ScriptPaceMode = paceMode ?? 'drama'
      const resolvedDuration: EpisodeDurationPreset = episodeDurationPresetOrDefault(
        durationPreset ?? structured.extraction?.durationPreset ?? DEFAULT_EPISODE_DURATION_PRESET
      )
      // 把项目里已有的场景/道具名喂给模型（已有图优先 + 同义折叠去噪）：
      // 避免模型每次重抽都给同一个门店/道具起新名字，资产列表越跑越多。
      const existingNames = collectExistingAssetNamesForPrompt(db)
      const request = buildExtractionRequest(structured, resolvedPaceMode, existingNames, resolvedDuration)
      const result = await llm.completeJson(request, parseExtraction)
      if (!result.ok) throw result.error
      // 场景归属在抽取阶段就写正：scenes 名字补全 + 台词 sceneIndex 归一到 1 起数组序号
      const assigned = normalizeSceneAssignments(
        structured,
        ensureExtractionScenes(structured, normalizeExtractionScenes(result.data))
      )
      let extraction: ScriptExtraction = {
        ...fillMissingScenePrompts(assigned.extraction),
        paceMode: resolvedPaceMode,
        ...(resolvedPaceMode === 'drama' ? { durationPreset: resolvedDuration } : {})
      }
      if (assigned.fixed > 0) {
        extraction.suggestions = [...extraction.suggestions, `已按场次正文校正 ${assigned.fixed} 条台词的场景归属`]
      }
      if (extraction.dialogue.length === 0) {
        const fallback = parseDialogueFallback(structured)
        if (fallback.length > 0) {
          extraction.dialogue = fallback as typeof extraction.dialogue
          extraction = normalizeSceneAssignments(structured, extraction).extraction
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
      applyExtractedCharacters(db, extraction.characters)
      // 场景/道具提示词同步到资产表：只写 features.prompt/阶段，不生成图片；自动抽取套阶段上限，并清理过期无图自动占位
      syncExtractionAssets(db, extraction, { autoLimits: true, pruneStale: true })
      return extraction
    },

    saveExtraction({ projectPath, episodeId, extraction }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const episode = resolveEpisode(db, episodeId)
      const row = episode ? latestScriptRow(db, episode.id) : undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '该集还没有导入剧本')
      const structured = ScriptStructuredSchema.parse(JSON.parse(String(row['structured'])))
      const base = normalizeExtractionScenes(normalizeExtractionAppearance(ScriptExtractionSchema.parse(extraction)))
      const parsed = fillMissingScenePrompts(
        normalizeSceneAssignments(structured, ensureExtractionScenes(structured, base)).extraction
      )
      const merged: ScriptStructured = { ...structured, extraction: parsed }
      db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(merged), String(row['id']))
      writeFileSync(join(projectPath, '剧本', '结构化.json'), JSON.stringify(merged, null, 2), 'utf-8')
      // 保存抽取结果时同步项目级故事设定，角色页改完设定后续生图立即生效
      if (hasStorySettingContent(parsed.setting)) writeStorySetting(db, parsed.setting)
      // 角色表同步：已有角色只补别名/外形，不覆盖用户选的重要度
      applyExtractedCharacters(db, parsed.characters)
      // 手动保存不套自动阶段上限（软限），页面里手动加的阶段可以超过 9/2/3；同时清理已被删掉的无图自动占位
      syncExtractionAssets(db, parsed, { autoLimits: false, pruneStale: true })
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
