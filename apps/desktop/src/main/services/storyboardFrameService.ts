import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  appError,
  isAppError,
  SHOT_BOARD_MAX_CANDIDATES,
  SHOT_BOARD_MAX_COUNT,
  ShotBoardDraftSchema
} from '@dc/contracts'
import type { ShotBoardCandidate, ShotBoardDraft, ShotBoardShotView, ShotBoardView } from '@dc/contracts'
import { currentProjectId, resolveEpisode } from './episodeService'
import { commitAll } from './workspaceService'
import { readStoryStyle } from './storySetting'
import { MAX_IMAGE_REFERENCES } from './imageService'
import type { ImageGenProvider, ImageGenerateResult, ImageService } from './imageService'
import type { LlmLike } from './scriptService'

export interface StoryboardFrameService {
  get(input: { projectPath: string; shotId: string }): ShotBoardView
  setEnabled(input: { projectPath: string; shotId: string; enabled: boolean }): ShotBoardView
  savePrompt(input: { projectPath: string; shotId: string; prompt: string }): ShotBoardView
  setRefs(input: { projectPath: string; shotId: string; assetIds: string[] }): ShotBoardView
  /** 用镜头信息 + 场景 + 出场人物 + 项目风格让 LLM 写画面描述提示词（不落库）。 */
  draftPrompt(input: { projectPath: string; shotId: string; idea: string; llm: LlmLike }): Promise<ShotBoardDraft>
  generate(input: { projectPath: string; shotId: string; count: number }): Promise<ShotBoardView>
  pick(input: { projectPath: string; shotId: string; path: string }): ShotBoardView
  /** 要求已 pick：把分镜图注册为该镜头首帧参考并把 enabled 置 1。 */
  apply(input: { projectPath: string; shotId: string }): ShotBoardView
  /** 生成页「生成分镜镜头」：本集已启用分镜图的镜头（含是否已单独出片）。 */
  listEnabled(input: { projectPath: string; episodeId?: string }): ShotBoardShotView[]
}

interface ShotBoardInfo {
  shotId: string
  segmentId: string
  segmentNo: number
  shotNo: number
  size: string | null
  durSec: number
  visual: string
  line: string | null
  speaker: string | null
  camera: string | null
  scene: string | null
  cast: string[]
  episodeId: string | null
  projectId: string
}

interface ShotBoardRow {
  id: string
  enabled: number
  prompt: string | null
  ref_asset_ids: string
  candidates: string
  picked_path: string | null
}

function parseStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

function parseCandidates(raw: string | null | undefined): ShotBoardCandidate[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => {
        if (!item || typeof item !== 'object') return null
        const path = (item as { path?: unknown }).path
        const createdAt = (item as { createdAt?: unknown }).createdAt
        if (typeof path !== 'string' || !path) return null
        return { path, createdAt: typeof createdAt === 'string' ? createdAt : new Date(0).toISOString() }
      })
      .filter((item): item is ShotBoardCandidate => item !== null)
  } catch {
    return []
  }
}

function parseImagePaths(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((item) => (item && typeof item === 'object' ? (item as { path?: unknown }).path : undefined))
      .filter((path): path is string => typeof path === 'string' && path.length > 0)
  } catch {
    return []
  }
}

function parseDraft(value: unknown): ShotBoardDraft {
  const parsed = ShotBoardDraftSchema.safeParse(value)
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('；'))
  }
  return parsed.data
}

export function createStoryboardFrameService(deps: {
  getDb: (path: string) => DatabaseSync | null
  images: ImageService
  /** 生图供应商在 IPC 层按当前设置创建；服务内部只在使用时取一次。 */
  getProvider: () => ImageGenProvider
}): StoryboardFrameService {
  function dbOf(projectPath: string): DatabaseSync {
    const db = deps.getDb(projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  /** 镜头 + 所属段上下文；shotId 不存在时给中文错误。 */
  function shotInfo(db: DatabaseSync, shotId: string): ShotBoardInfo {
    const row = db
      .prepare(
        `SELECT s.id, s.no, s.dur_sec, s.size, s.visual, s.line, s.speaker, s.camera,
                s.segment_id, seg.no AS segment_no, seg.scene, seg."cast" AS cast,
                seg.episode_id, seg.project_id
         FROM shot s JOIN segment seg ON seg.id = s.segment_id
         WHERE s.id = ?`
      )
      .get(shotId) as Record<string, unknown> | undefined
    if (!row) throw appError('validate', 'NOT_FOUND', '找不到该镜头（可能分镜已重新生成，请刷新页面）')
    return {
      shotId,
      segmentId: String(row['segment_id']),
      segmentNo: Number(row['segment_no']),
      shotNo: Number(row['no']),
      size: (row['size'] as string | null) ?? null,
      durSec: Number(row['dur_sec']) || 0,
      visual: String(row['visual'] ?? ''),
      line: (row['line'] as string | null) ?? null,
      speaker: (row['speaker'] as string | null) ?? null,
      camera: (row['camera'] as string | null) ?? null,
      scene: (row['scene'] as string | null) ?? null,
      cast: parseStringArray(row['cast'] as string | null),
      episodeId: (row['episode_id'] as string | null) ?? null,
      projectId: String(row['project_id'])
    }
  }

  function rowOf(db: DatabaseSync, shotId: string): ShotBoardRow | undefined {
    return db
      .prepare(
        'SELECT id, enabled, prompt, ref_asset_ids, candidates, picked_path FROM shot_board WHERE shot_id = ?'
      )
      .get(shotId) as ShotBoardRow | undefined
  }

  function viewOf(info: ShotBoardInfo, row: ShotBoardRow | undefined): ShotBoardView {
    return {
      shotId: info.shotId,
      segmentId: info.segmentId,
      segmentNo: info.segmentNo,
      shotNo: info.shotNo,
      enabled: Number(row?.enabled ?? 0) === 1,
      prompt: row?.prompt ?? null,
      refAssetIds: parseStringArray(row?.ref_asset_ids),
      candidates: parseCandidates(row?.candidates),
      pickedPath: row?.picked_path ?? null
    }
  }

  /** 统一 upsert：只覆盖调用方明确传入的字段，其余保留。 */
  function save(
    db: DatabaseSync,
    info: ShotBoardInfo,
    patch: {
      enabled?: boolean
      prompt?: string | null
      refAssetIds?: string[]
      candidates?: ShotBoardCandidate[]
      pickedPath?: string | null
    }
  ): ShotBoardView {
    const existing = rowOf(db, info.shotId)
    const now = new Date().toISOString()
    const enabled = patch.enabled === undefined ? Number(existing?.enabled ?? 0) : patch.enabled ? 1 : 0
    const prompt = patch.prompt === undefined ? (existing?.prompt ?? null) : patch.prompt
    const refAssetIds = patch.refAssetIds ?? parseStringArray(existing?.ref_asset_ids)
    const candidates = patch.candidates ?? parseCandidates(existing?.candidates)
    const pickedPath = patch.pickedPath === undefined ? (existing?.picked_path ?? null) : patch.pickedPath
    if (existing) {
      db.prepare(
        'UPDATE shot_board SET enabled = ?, prompt = ?, ref_asset_ids = ?, candidates = ?, picked_path = ?, updated_at = ? WHERE shot_id = ?'
      ).run(
        enabled,
        prompt,
        JSON.stringify(refAssetIds),
        JSON.stringify(candidates),
        pickedPath,
        now,
        info.shotId
      )
    } else {
      db.prepare(
        `INSERT INTO shot_board
           (id, project_id, shot_id, segment_id, enabled, prompt, ref_asset_ids, candidates, picked_path, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        randomUUID(),
        info.projectId,
        info.shotId,
        info.segmentId,
        enabled,
        prompt,
        JSON.stringify(refAssetIds),
        JSON.stringify(candidates),
        pickedPath,
        now,
        now
      )
    }
    return viewOf(info, rowOf(db, info.shotId))
  }

  /** ref_asset_ids → 每个资产的第一张可用图（去重，顺序保持）。 */
  function assetPaths(db: DatabaseSync, projectId: string, assetIds: string[]): string[] {
    const out: string[] = []
    for (const assetId of assetIds) {
      const asset = db
        .prepare('SELECT id, name, images FROM asset WHERE id = ? AND project_id = ?')
        .get(assetId, projectId) as { id: string; name: string; images: string | null } | undefined
      if (!asset) throw appError('validate', 'NOT_FOUND', `参考资产不存在：${assetId}`)
      const first = parseImagePaths(asset.images)[0]
      if (!first) throw appError('validate', 'VALIDATION', `资产「${asset.name}」还没有可用图片`)
      if (!out.includes(first)) out.push(first)
    }
    return out
  }

  /** 参考资产的文字描述：生图通道不支持图生图时，用它把资产特征写进提示词。 */
  function assetDescriptions(db: DatabaseSync, projectId: string, assetIds: string[]): string {
    const parts: string[] = []
    for (const assetId of assetIds) {
      const asset = db
        .prepare('SELECT name, kind, features, images FROM asset WHERE id = ? AND project_id = ?')
        .get(assetId, projectId) as
        | { name: string; kind: string; features: string | null; images: string | null }
        | undefined
      if (!asset) continue
      const label = asset.kind === 'scene' ? '场景' : asset.kind === 'character' ? '人物' : '道具'
      let detail = ''
      try {
        const features = asset.features ? (JSON.parse(asset.features) as Record<string, unknown>) : {}
        const prompt = typeof features['prompt'] === 'string' ? features['prompt'] : ''
        const appearance = typeof features['appearance'] === 'string' ? features['appearance'] : ''
        detail = (appearance || prompt).trim()
      } catch {
        detail = ''
      }
      parts.push(detail ? `${label}「${asset.name}」：${detail}` : `${label}「${asset.name}」`)
    }
    if (parts.length === 0) return ''
    return `\n\n画面参考（按此描述还原，不要画成参考缩略图样式）：\n- ${parts.join('\n- ')}`
  }

  function validateRefIds(db: DatabaseSync, projectId: string, assetIds: string[]): string[] {
    const unique = [...new Set(assetIds.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))]
    if (unique.length > MAX_IMAGE_REFERENCES) {
      throw appError('validate', 'VALIDATION', `分镜图参考资产最多 ${MAX_IMAGE_REFERENCES} 个`)
    }
    assetPaths(db, projectId, unique)
    return unique
  }

  return {
    get({ projectPath, shotId }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      return viewOf(info, rowOf(db, shotId))
    },

    setEnabled({ projectPath, shotId, enabled }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      const view = save(db, info, { enabled })
      commitAll(projectPath, `[④提示词] 分镜图: 第 ${info.segmentNo} 段镜 ${info.shotNo} ${enabled ? '启用' : '关闭'}`)
      return view
    },

    savePrompt({ projectPath, shotId, prompt }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      const text = prompt.trim()
      const view = save(db, info, { prompt: text || null })
      commitAll(projectPath, `[④提示词] 分镜图提示词: 第 ${info.segmentNo} 段镜 ${info.shotNo}`)
      return view
    },

    setRefs({ projectPath, shotId, assetIds }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      const ids = validateRefIds(db, info.projectId, assetIds)
      const view = save(db, info, { refAssetIds: ids })
      commitAll(projectPath, `[④提示词] 分镜图参考: 第 ${info.segmentNo} 段镜 ${info.shotNo} ${ids.length} 张`)
      return view
    },

    async draftPrompt({ projectPath, shotId, idea, llm }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      const castNames =
        info.cast.length > 0
          ? (
              db
                .prepare(
                  `SELECT name FROM asset WHERE project_id = ? AND kind = 'character' AND id IN (${info.cast
                    .map(() => '?')
                    .join(',')})`
                )
                .all(info.projectId, ...info.cast) as { name: string }[]
            ).map((row) => row.name)
          : []
      const characters = [...new Set([...castNames, ...(info.speaker ? [info.speaker] : [])])]
      const style = readStoryStyle(db)
      const system = [
        '你是短剧分镜首帧图的提示词写手。',
        '根据镜头信息写一段可直接用于 AI 生图的画面描述：只写这一帧里看得见的内容——',
        '人物外观/站位/动作/表情、环境与陈设、构图与景别、光线与色调。',
        '不要写运镜、时间码、镜头运动、台词口型、音效，不写分镜序列，不要解释。',
        '只输出 JSON：{"prompt":"..."}，prompt 用中文、60–160 字。'
      ].join('')
      const user = [
        `镜头：第 ${info.segmentNo} 段第 ${info.shotNo} 镜`,
        `景别：${info.size ?? '中景'}`,
        `机位/角度：${info.camera ?? '固定'}`,
        `时长：${info.durSec}s`,
        `画面：${info.visual}`,
        info.line ? `台词：${info.line}` : '',
        info.speaker ? `说话人：${info.speaker}` : '',
        `场景：${info.scene ?? '待确认'}`,
        `出场人物：${characters.length ? characters.join('、') : '（无明确人物）'}`,
        `项目风格：${style?.prompt ?? '（未设置）'}`,
        idea.trim() ? `补充想法：${idea.trim()}` : ''
      ]
        .filter(Boolean)
        .join('\n')
      try {
        const result = await llm.completeJson(
          { system, temperature: 0.7, messages: [{ role: 'user', content: user }] },
          parseDraft
        )
        if (!result.ok) throw result.error
        return { prompt: result.data.prompt.trim() }
      } catch (e) {
        if (isAppError(e)) throw e
        throw appError('run', 'PROVIDER_ERROR', `分镜图提示词生成失败：${e instanceof Error ? e.message : String(e)}`)
      }
    },

    async generate({ projectPath, shotId, count }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      const view = viewOf(info, rowOf(db, shotId))
      if (!view.prompt || !view.prompt.trim()) {
        throw appError('validate', 'VALIDATION', '先写分镜图提示词，再生成候选图')
      }
      if (!Number.isInteger(count) || count < 1 || count > SHOT_BOARD_MAX_COUNT) {
        throw appError('validate', 'VALIDATION', `张数必须是 1–${SHOT_BOARD_MAX_COUNT} 的整数`)
      }
      const project = db.prepare('SELECT aspect FROM project LIMIT 1').get() as
        | { aspect: string | null }
        | undefined
      const ratio = project?.aspect ?? '16:9'
      const references = assetPaths(db, info.projectId, view.refAssetIds)
      const provider = deps.getProvider()
      const created: ShotBoardCandidate[] = []
      let notice: string | undefined
      let prompt = view.prompt
      let refs = references
      for (let i = 0; i < count; i++) {
        const gen = async (withRefs: string[], text: string): Promise<ImageGenerateResult> =>
          deps.images.generate({
            projectPath,
            prompt: text,
            ...(withRefs.length ? { references: withRefs } : {}),
            kind: 'generated',
            name: `分镜-段${String(info.segmentNo).padStart(2, '0')}-镜${info.shotNo}`,
            subdir: '分镜',
            size: '2K',
            ratio,
            provider
          })
        let result: ImageGenerateResult
        try {
          result = await gen(refs, prompt)
        } catch (error) {
          // 当前生图通道只支持文生图时，退化为「把参考资产写进文字描述」再生成一次
          const message = isAppError(error) ? error.message : String(error)
          if (refs.length === 0 || !/不支持图生图/.test(message)) throw error
          const desc = assetDescriptions(db, info.projectId, view.refAssetIds)
          refs = []
          prompt = `${view.prompt}${desc}`
          notice = '当前生图通道（Agnes 网关）只支持文生图：已按所选资产的文字描述生成。要真正用参考图控制构图，请到设置把生图切换为「Agnes（原生）」。'
          result = await gen(refs, prompt)
        }
        created.push({ path: result.path, createdAt: new Date().toISOString() })
      }
      const candidates = [...view.candidates, ...created].slice(-SHOT_BOARD_MAX_CANDIDATES)
      const next = { ...save(db, info, { candidates }), ...(notice ? { notice } : {}) }
      commitAll(
        projectPath,
        `[④提示词] 分镜图: 第 ${info.segmentNo} 段镜 ${info.shotNo} 抽 ${created.length} 张`
      )
      return next
    },

    pick({ projectPath, shotId, path }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      const view = viewOf(info, rowOf(db, shotId))
      if (view.candidates.length === 0) {
        throw appError('validate', 'VALIDATION', '还没有候选图，先生成候选再选')
      }
      if (!view.candidates.some((candidate) => candidate.path === path)) {
        throw appError('validate', 'NOT_FOUND', '找不到这张候选图（可能已被新的候选覆盖），请刷新后重选')
      }
      const next = save(db, info, { pickedPath: path })
      commitAll(projectPath, `[④提示词] 分镜图确认: 第 ${info.segmentNo} 段镜 ${info.shotNo}`)
      return next
    },

    apply({ projectPath, shotId }) {
      const db = dbOf(projectPath)
      const info = shotInfo(db, shotId)
      const view = viewOf(info, rowOf(db, shotId))
      if (!view.pickedPath) {
        throw appError('validate', 'VALIDATION', '请先选中一张候选图，再点「确认使用」')
      }
      // picked_path 已落库；这里只把开关置 1（apply 后该镜从整段生成中剥离）
      const next = save(db, info, { enabled: true, pickedPath: view.pickedPath })
      commitAll(projectPath, `[④提示词] 分镜图应用: 第 ${info.segmentNo} 段镜 ${info.shotNo}`)
      return next
    },

    listEnabled({ projectPath, episodeId }) {
      const db = dbOf(projectPath)
      const projectId = currentProjectId(db)
      if (!projectId) return []
      const episode = resolveEpisode(db, episodeId)
      if (!episode) return []
      const rows = db
        .prepare(
          `SELECT b.shot_id, b.segment_id, b.enabled, b.picked_path, b.prompt, s.no AS shot_no, s.dur_sec, s.size, s.visual,
                  seg.no AS segment_no
           FROM shot_board b
           JOIN shot s ON s.id = b.shot_id
           JOIN segment seg ON seg.id = b.segment_id
           WHERE b.project_id = ? AND b.enabled = 1 AND (seg.episode_id = ? OR seg.episode_id IS NULL)
           ORDER BY seg.no, s.no`
        )
        .all(projectId, episode.id) as Record<string, unknown>[]
      const done = new Set<string>()
      const gens = db
        .prepare("SELECT request FROM generation WHERE state = 'done' AND file IS NOT NULL AND request LIKE '%\"shotId\"%'")
        .all() as { request: string | null }[]
      for (const gen of gens) {
        if (!gen.request) continue
        try {
          const req = JSON.parse(gen.request) as { shotId?: unknown }
          if (typeof req.shotId === 'string') done.add(req.shotId)
        } catch {
          // 旧任务 request 不是 JSON 时忽略
        }
      }
      return rows.map((row) => ({
        shotId: String(row['shot_id']),
        segmentId: String(row['segment_id']),
        segmentNo: Number(row['segment_no']),
        shotNo: Number(row['shot_no']),
        size: (row['size'] as string | null) ?? null,
        durSec: Number(row['dur_sec']) || 0,
        visual: String(row['visual'] ?? ''),
        enabled: Number(row['enabled']) === 1,
        pickedPath: (row['picked_path'] as string | null) ?? null,
        prompt: (row['prompt'] as string | null) ?? null,
        generated: done.has(String(row['shot_id']))
      }))
    }
  }
}
