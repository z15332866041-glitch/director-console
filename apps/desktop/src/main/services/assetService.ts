import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import {
  appError,
  ScriptStructuredSchema,
  isNightSceneName,
  isNightTimeValue,
  nightSceneName,
  sceneBaseName,
  sceneIsNightOnly,
  sceneTimeOfDay
} from '@dc/contracts'
import type { ScriptScene } from '@dc/contracts'
import { commitAll } from './workspaceService'
import { parseAssetFeatures } from './extractionAssetSync'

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
  /** 资产特征：场景/道具的提示词、夜图变体信息等。 */
  features: Record<string, unknown>
}

/** 参考图来源：手动绑定，或按角色/场景/道具自动解析。 */
export interface ManifestRef {
  order: number
  assetId: string
  name: string
  path: string
  exists: boolean
  /** 手动 / 角色:xxx / 场景:xxx / 道具:xxx */
  source: string
  /** true = segment.cast 手动绑定；false = 本次自动补位 */
  manual: boolean
}

export interface AssetService {
  list(input: { projectPath: string }): AssetInfo[]
  upsert(input: { projectPath: string; kind: AssetKind; name: string; filePath?: string }): AssetInfo
  setPrompt(input: { projectPath: string; assetId: string; prompt: string }): AssetInfo
  bind(input: { projectPath: string; segmentNo: number; assetIds: string[] }): { segmentNo: number; cast: string[] }
  gap(input: { projectPath: string }): { segmentNo: number; reason: string }[]
  manifest(input: { projectPath: string; segmentNo: number }): { refs: ManifestRef[]; warnings: string[] }
  consistency(input: { projectPath: string }): { issues: { level: string; code: string; message: string }[] }
}

/** 单段参考图上限，和生图/视频适配器的 @图片 槽位保持一致 */
const MAX_REFS = 9
const SKIP_SPEAKERS = new Set(['未知', '旁白'])
const IMPORTANCE_RANK: Record<string, number> = { lead: 0, support: 1, npc: 2 }

interface AssetRow {
  id: string
  kind: AssetKind
  name: string
  aliases: string[]
  images: AssetImage[]
  features: Record<string, unknown>
}

interface ImageEntry {
  asset: AssetRow
  image: AssetImage
}

function sha256File(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function parseAliases(raw: unknown): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return Array.isArray(parsed) ? parsed.map((x) => String(x)).filter(Boolean) : []
  } catch {
    return []
  }
}

/** 资产所有图片按入库顺序展开，最后一张就是最新生成的图。 */
function latestEntry(rows: AssetRow[]): ImageEntry | null {
  let latest: ImageEntry | null = null
  for (const asset of rows) {
    const image = asset.images[asset.images.length - 1]
    if (image) latest = { asset, image }
  }
  return latest
}

function pathKey(projectPath: string, path: string): string {
  const abs = resolve(projectPath, path).replace(/\\/g, '/')
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** 提示词里出现这些词时按夜景处理（场景 timeOfDay 只有「白天+夜晚」两可时用）。 */
const NIGHT_PROMPT_RE = /夜晚|夜里|深夜|夜幕|入夜|晚上/

/** 读取抽取结果里的场景表；旧数据/坏数据返回空数组，不影响 manifest。 */
function extractionScenes(db: DatabaseSync): ScriptScene[] {
  try {
    const row = db.prepare('SELECT structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as
      | { structured: string }
      | undefined
    if (!row) return []
    const parsed = ScriptStructuredSchema.safeParse(JSON.parse(row.structured))
    return parsed.success ? (parsed.data.extraction?.scenes ?? []) : []
  } catch {
    return []
  }
}

/** 段场景是否夜戏：`场景名·夜` 后缀、抽取时段只有夜、或提示词明确写夜景。 */
function isNightSceneSegment(scene: string, scenes: ScriptScene[], prompt: string): boolean {
  if (isNightSceneName(scene)) return true
  const base = sceneBaseName(scene)
  const matched = scenes.find((item) => item.name.trim() === base)
  if (matched && sceneIsNightOnly(matched)) return true
  if (matched && sceneTimeOfDay(matched).some((value) => isNightTimeValue(value)) && NIGHT_PROMPT_RE.test(prompt)) {
    return true
  }
  return NIGHT_PROMPT_RE.test(prompt)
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
      images: row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : [],
      features: parseAssetFeatures(row['features'])
    }
  }

  function assetsOf(db: DatabaseSync): AssetRow[] {
    const rows = db.prepare('SELECT id, kind, name, aliases, images, features FROM asset ORDER BY rowid').all() as Record<
      string,
      unknown
    >[]
    return rows.map((row) => ({
      id: String(row['id']),
      kind: String(row['kind']) as AssetKind,
      name: String(row['name']),
      aliases: parseAliases(row['aliases']),
      images: row['images'] ? (JSON.parse(String(row['images'])) as AssetImage[]) : [],
      features: parseAssetFeatures(row['features'])
    }))
  }

  /**
   * 解析一段的参考图：手动 cast 最前，再按镜头角色 → 场景 → 提示词道具自动补位。
   * 去重按绝对路径，最多 9 张；每张带来源标签，提示词页和生成任务共用同一结果。
   */
  function resolveManifest(
    db: DatabaseSync,
    projectPath: string,
    segmentNo: number
  ): { refs: ManifestRef[]; warnings: string[] } {
    const seg = db.prepare('SELECT id, scene, "cast" FROM segment WHERE no = ?').get(segmentNo) as
      | { id: string; scene: string | null; cast: string | null }
      | undefined
    if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)

    const assets = assetsOf(db)
    const byId = new Map(assets.map((a) => [a.id, a]))
    const refs: ManifestRef[] = []
    const seen = new Set<string>()

    function add(assetId: string, name: string, image: AssetImage | null, source: string, manual: boolean): void {
      const path = image?.path ?? ''
      const key = path ? pathKey(projectPath, path) : `asset:${assetId}`
      if (seen.has(key)) return
      seen.add(key)
      refs.push({
        order: refs.length + 1,
        assetId,
        name,
        path,
        exists: path ? existsSync(join(projectPath, path)) : false,
        source,
        manual
      })
    }

    // a/d. 手动 cast 优先，保持绑定顺序
    const cast = seg.cast ? (JSON.parse(seg.cast) as string[]) : []
    for (const id of cast) {
      const asset = byId.get(id)
      if (!asset) {
        add(id, id, null, '手动', true)
        continue
      }
      add(asset.id, asset.name, asset.images[asset.images.length - 1] ?? null, '手动', true)
    }

    // b. 镜头里出现的角色：按台词语序去重，主角优先，取该角色最新一张人设图
    const shots = db.prepare('SELECT speaker FROM shot WHERE segment_id = ? ORDER BY no').all(seg.id) as {
      speaker: string | null
    }[]
    const speakers = [...new Set(shots.map((s) => (s.speaker ?? '').trim()).filter((s) => s && !SKIP_SPEAKERS.has(s)))]
    if (speakers.length > 0) {
      const importance = new Map<string, string>()
      const characterRows = db.prepare('SELECT name, aliases, importance FROM character').all() as {
        name: string
        aliases: string | null
        importance: string
      }[]
      for (const row of characterRows) {
        importance.set(row.name, row.importance)
        for (const alias of parseAliases(row.aliases)) importance.set(alias, row.importance)
      }
      const characterAssets = assets.filter((a) => a.kind === 'character')
      const resolved = speakers
        .map((speaker, index) => {
          const rows = characterAssets.filter((a) => a.name === speaker || a.aliases.includes(speaker))
          const entry = latestEntry(rows)
          const importanceKey = rows.find((a) => a.name === speaker)?.name ?? rows[0]?.name ?? speaker
          return { entry, index, rank: IMPORTANCE_RANK[importance.get(importanceKey) ?? ''] ?? 3 }
        })
        .filter((x): x is { entry: ImageEntry; index: number; rank: number } => x.entry !== null)
      resolved.sort((a, b) => a.rank - b.rank || a.index - b.index)
      for (const { entry } of resolved) {
        add(entry.asset.id, entry.asset.name, entry.image, `角色:${entry.asset.name}`, false)
      }
    }

    // 提示词正文：夜戏判定与道具自动匹配共用
    const promptRow = db
      .prepare('SELECT text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
      .get(seg.id) as { text: string } | undefined
    const prompt = promptRow?.text ?? ''

    // c. 段场景字段 → 场景图：夜戏优先 `场景名·夜`，没有夜图则回落基准图
    const scene = (seg.scene ?? '').trim()
    if (scene) {
      const sceneAssets = assets.filter((a) => a.kind === 'scene')
      const baseName = sceneBaseName(scene)
      const dayAssets = sceneAssets.filter((a) => !isNightSceneName(a.name) && a.features['variant'] !== 'night')
      const exact = (name: string): ImageEntry | null => latestEntry(sceneAssets.filter((a) => a.name === name))
      const containment = (rows: AssetRow[], target: string): ImageEntry | null => {
        const names = [...new Set(rows.map((a) => a.name))]
        let bestName: string | null = null
        let bestScore = 0
        for (const name of names) {
          const score = name === target ? 2 : name.includes(target) || target.includes(name) ? 1 : 0
          if (score === 0) continue
          if (bestName === null || score > bestScore || (score === bestScore && name.length < bestName.length)) {
            bestName = name
            bestScore = score
          }
        }
        return bestName ? latestEntry(rows.filter((a) => a.name === bestName)) : null
      }
      const night = isNightSceneSegment(scene, extractionScenes(db), prompt)
      const entry = night
        ? exact(nightSceneName(baseName)) ?? exact(baseName) ?? containment(dayAssets, baseName)
        : exact(baseName) ?? containment(dayAssets, scene)
      if (entry) add(entry.asset.id, entry.asset.name, entry.image, `场景:${scene}`, false)
    }

    // c. 提示词正文里出现的道具名，按首次出现位置排序
    if (prompt) {
      const propAssets = assets.filter((a) => a.kind === 'prop')
      const names = [...new Set(propAssets.map((a) => a.name))]
      const picked: { name: string; at: number; entry: ImageEntry }[] = []
      for (const name of names) {
        const at = prompt.indexOf(name)
        if (at < 0) continue
        const entry = latestEntry(propAssets.filter((a) => a.name === name))
        if (entry) picked.push({ name, at, entry })
      }
      picked.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name, 'zh-Hans-CN'))
      for (const item of picked) {
        add(item.entry.asset.id, item.entry.asset.name, item.entry.image, `道具:${item.entry.asset.name}`, false)
      }
    }

    const warnings: string[] = []
    const total = refs.length
    if (total === 0) warnings.push('本段还没有可用参考图')
    if (total > MAX_REFS) warnings.push(`参考图 ${total} 张，超过 ${MAX_REFS} 张上限，多余会被忽略`)
    const capped = refs.slice(0, MAX_REFS).map((ref, i) => ({ ...ref, order: i + 1 }))
    for (const ref of capped) {
      if (!ref.exists) warnings.push(`@图片${ref.order} 缺图：${ref.name}`)
    }
    return { refs: capped, warnings }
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
      return {
        id,
        kind,
        name: name.trim(),
        status: images.length ? 'ready' : 'missing',
        images,
        features: parseAssetFeatures(existing?.['features'])
      }
    },

    setPrompt({ projectPath, assetId, prompt }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const row = db.prepare('SELECT * FROM asset WHERE id = ?').get(assetId) as Record<string, unknown> | undefined
      if (!row) throw appError('validate', 'NOT_FOUND', '找不到资产')
      const features = { ...parseAssetFeatures(row['features']), prompt }
      db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(JSON.stringify(features), assetId)
      commitAll(projectPath, `[⑤资产] 提示词: ${String(row['kind'])}/${String(row['name'])}`)
      return rowToInfo({ ...row, features: JSON.stringify(features) })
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
      return resolveManifest(db, projectPath, segmentNo)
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
      const segs = db.prepare('SELECT no FROM segment ORDER BY no').all() as { no: number }[]
      const gaps: { segmentNo: number; reason: string }[] = []
      for (const s of segs) {
        const { refs } = resolveManifest(db, projectPath, s.no)
        if (refs.length === 0) {
          gaps.push({ segmentNo: s.no, reason: '本段还没有可用参考图' })
          continue
        }
        for (const ref of refs) {
          if (!ref.exists) gaps.push({ segmentNo: s.no, reason: `参考图缺文件：${ref.name}` })
        }
      }
      return gaps
    }
  }
}
