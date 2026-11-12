import type { DatabaseSync } from 'node:sqlite'
import { appError, buildNightScenePrompt, buildPropPrompt, isNightSceneName, sceneBaseName } from '@dc/contracts'
import type { ImageGenProvider, ImageService } from './imageService'
import { parseAssetFeatures } from './extractionAssetSync'

export type MissingImageVariant = 'day' | 'night' | 'prop'

export interface MissingImageTask {
  assetId: string
  name: string
  kind: 'scene' | 'prop'
  variant: MissingImageVariant
  /** 真正发给生图供应商的提示词（夜图已带构图约束，物品已补背景要求）。 */
  prompt: string
  /** 项目相对参考图；夜图由服务在生成前解析成基准图最新一张。 */
  references: string[]
  baseAssetId?: string
  baseName?: string
}

export interface AssetImageGenerationItem {
  assetId: string
  name: string
  kind: 'scene' | 'prop'
  variant: MissingImageVariant
  status: 'generated' | 'failed' | 'skipped'
  path?: string
  message?: string
}

export interface AssetImageGenerationSummary {
  total: number
  generated: number
  failed: number
  skipped: number
  items: AssetImageGenerationItem[]
}

export interface AssetImageProgress {
  index: number
  total: number
  name: string
  kind: 'scene' | 'prop'
  variant: MissingImageVariant
  status: 'generated' | 'failed'
}

export interface AssetImageGenerationService {
  plan(input: { projectPath: string }): { tasks: MissingImageTask[]; skipped: AssetImageGenerationItem[] }
  generateMissing(input: {
    projectPath: string
    /** 生成时所在的集：只用于用量台账归属 */
    episodeId?: string
    /** 显式覆盖画幅（如 4:3）；不传按 imageService 默认（场景走项目比例） */
    ratio?: string
    /** 显式覆盖分辨率；不传按 imageService 默认（场景 2K） */
    size?: string
    provider: ImageGenProvider
    onProgress?: (progress: AssetImageProgress) => void
  }): Promise<AssetImageGenerationSummary>
}

interface PlanRow {
  id: string
  kind: string
  name: string
  images: { path: string }[]
  features: Record<string, unknown>
}

function parseImages(raw: unknown): { path: string }[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return Array.isArray(parsed) ? (parsed as { path: string }[]) : []
  } catch {
    return []
  }
}

/** 物品图：提示词没写背景要求时补一句，保证产出可直接当参考图。 */
export function buildPropImagePrompt(prompt: string): string {
  return buildPropPrompt(prompt)
}

function isNightVariant(row: PlanRow): boolean {
  return row.features['variant'] === 'night' || (row.kind === 'scene' && isNightSceneName(row.name))
}

function readRows(db: DatabaseSync): PlanRow[] {
  const rows = db.prepare('SELECT id, kind, name, images, features FROM asset ORDER BY rowid').all() as Record<
    string,
    unknown
  >[]
  return rows
    .filter((row) => row['kind'] === 'scene' || row['kind'] === 'prop')
    .map((row) => ({
      id: String(row['id']),
      kind: String(row['kind']),
      name: String(row['name']),
      images: parseImages(row['images']),
      features: parseAssetFeatures(row['features'])
    }))
}

function resolveBase(rows: PlanRow[], row: PlanRow): PlanRow | undefined {
  const baseId = row.features['baseAssetId']
  if (typeof baseId === 'string') {
    const byId = rows.find((item) => item.id === baseId)
    if (byId) return byId
  }
  const name = sceneBaseName(row.name)
  return rows.find((item) => item.kind === 'scene' && item.name === name)
}

/**
 * 只挑「kind=scene/prop + 还没有图 + 有提示词」的资产，按可生成顺序排列：
 * 场景基准图（day）→ 夜图变体（依赖基准图）→ 物品图。
 */
export function planMissingAssetImages(db: DatabaseSync): {
  tasks: MissingImageTask[]
  skipped: AssetImageGenerationItem[]
} {
  const rows = readRows(db)
  const tasks: MissingImageTask[] = []
  const skipped: AssetImageGenerationItem[] = []
  for (const row of rows) {
    if (row.images.length > 0) continue
    const prompt = String(row.features['prompt'] ?? '').trim()
    if (!prompt) {
      skipped.push({
        assetId: row.id,
        name: row.name,
        kind: row.kind === 'prop' ? 'prop' : 'scene',
        variant: row.kind === 'prop' ? 'prop' : 'day',
        status: 'skipped',
        message: '缺少提示词'
      })
      continue
    }
    if (row.kind === 'prop') {
      tasks.push({
        assetId: row.id,
        name: row.name,
        kind: 'prop',
        variant: 'prop',
        prompt: buildPropImagePrompt(prompt),
        references: []
      })
      continue
    }
    const night = isNightVariant(row)
    const base = night ? resolveBase(rows, row) : undefined
    tasks.push({
      assetId: row.id,
      name: row.name,
      kind: 'scene',
      variant: night ? 'night' : 'day',
      prompt: night ? buildNightScenePrompt(prompt) : prompt,
      references: night ? base?.images.slice(-1).map((image) => image.path) ?? [] : [],
      ...(night && base ? { baseAssetId: base.id, baseName: base.name } : {})
    })
  }
  const rank = (variant: MissingImageVariant): number => (variant === 'day' ? 0 : variant === 'night' ? 1 : 2)
  tasks.sort((a, b) => rank(a.variant) - rank(b.variant))
  return { tasks, skipped }
}

function readLatestAssetImage(db: DatabaseSync, assetId: string | undefined): string | undefined {
  if (!assetId) return undefined
  const row = db.prepare('SELECT images FROM asset WHERE id = ?').get(assetId) as { images: string | null } | undefined
  const images = parseImages(row?.images)
  return images[images.length - 1]?.path
}

/** 生图会重写 features；把夜图变体等归属信息补回去，避免下次丢失基准关系。 */
function mergeTaskFeatures(db: DatabaseSync, task: MissingImageTask): void {
  const row = db.prepare('SELECT features FROM asset WHERE id = ?').get(task.assetId) as
    | { features: string | null }
    | undefined
  if (!row) return
  const features: Record<string, unknown> = {
    ...parseAssetFeatures(row.features),
    prompt: task.prompt,
    kind: task.kind
  }
  if (task.kind === 'scene') features['variant'] = task.variant
  if (task.baseAssetId) features['baseAssetId'] = task.baseAssetId
  db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(JSON.stringify(features), task.assetId)
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message)
  return String(error)
}

export function createAssetImageGenerationService(deps: {
  getDb: (path: string) => DatabaseSync | null
  images: ImageService
}): AssetImageGenerationService {
  return {
    plan({ projectPath }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      return planMissingAssetImages(db)
    },

    async generateMissing({ projectPath, episodeId, ratio, size, provider, onProgress }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      const { tasks, skipped } = planMissingAssetImages(db)
      const items: AssetImageGenerationItem[] = [...skipped]
      let generated = 0
      let failed = 0
      for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i]!
        try {
          // 夜图必须以基准图最新一张为参考图（基准图可能刚在本轮生成）
          const references =
            task.variant === 'night'
              ? [readLatestAssetImage(db, task.baseAssetId) ?? ''].filter(Boolean)
              : task.references
          if (task.variant === 'night' && references.length === 0) {
            throw appError('validate', 'VALIDATION', '缺少基准图，无法生成夜图')
          }
          const result = await deps.images.generate({
            projectPath,
            prompt: task.prompt,
            kind: task.kind,
            name: task.name,
            references,
            ...(ratio ? { ratio } : {}),
            ...(size ? { size } : {}),
            ...(episodeId ? { episodeId } : {}),
            provider
          })
          mergeTaskFeatures(db, task)
          generated++
          items.push({
            assetId: task.assetId,
            name: task.name,
            kind: task.kind,
            variant: task.variant,
            status: 'generated',
            path: result.path
          })
          onProgress?.({ index: i + 1, total: tasks.length, name: task.name, kind: task.kind, variant: task.variant, status: 'generated' })
        } catch (error) {
          // 单张失败不中断整批
          failed++
          items.push({
            assetId: task.assetId,
            name: task.name,
            kind: task.kind,
            variant: task.variant,
            status: 'failed',
            message: errorMessage(error)
          })
          onProgress?.({ index: i + 1, total: tasks.length, name: task.name, kind: task.kind, variant: task.variant, status: 'failed' })
        }
      }
      return { total: tasks.length, generated, failed, skipped: skipped.length, items }
    }
  }
}
