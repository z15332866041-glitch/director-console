import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { appError, buildPropPrompt } from '@dc/contracts'
import { resolveSegmentRef } from './episodeService'
import { commitAll } from './workspaceService'
import { readStoryStyle } from './storySetting'

export interface ImageGenProvider {
  id: string
  generate(req: { prompt: string; references?: string[]; size?: string; ratio?: string }): Promise<
    { ok: true; data: { bytes: Buffer; mime: string } } | { ok: false; error: unknown }
  >
}

/** 生成结果落库时的资产类型；character/scene/prop 会归档到对应资产名下 */
export type ImageAssetKind = 'generated' | 'character' | 'scene' | 'prop'

/** 单次生图最多参考图张数（与 openai-images 适配器的上限一致） */
export const MAX_IMAGE_REFERENCES = 9

export type SceneViewRole = 'main' | 'reverse' | 'top' | 'oblique'

export interface ImageGenerateInput {
  projectPath: string
  prompt: string
  segmentNo?: number
  /** 显式参考图：项目相对路径或绝对路径，与 segment cast 参考图合并去重 */
  references?: string[]
  /** 资产类型，默认 generated */
  kind?: ImageAssetKind
  /** 资产名；character/scene/prop 命中同名资产时追加图片，否则新建 */
  name?: string
  /** 阶段图：把这张图标记为某个阶段的图（features.phases 由调用方维护） */
  phaseId?: string
  /** false = 调用方已自行拼好全剧风格，imageService 不再前置风格提示词（阶段图用） */
  appendStyle?: boolean
  /** 生成时所在的集：只用于用量台账归属，资产库本身全剧共享 */
  episodeId?: string
  /** 场景四视图角色：main / reverse / top / oblique */
  viewRole?: SceneViewRole
  /** 落盘子目录（相对 资产/），如 场景/四视图/便利店门口；不传走 generated */
  subdir?: string
  /** 目标尺寸（如 1024x1536）；由供应商适配器决定是否直接使用 */
  size?: string
  /** 宽高比回退（如 2:3）：供应商不支持上面的尺寸时使用 */
  ratio?: string
  provider: ImageGenProvider
}

export interface ImageGenerateResult {
  assetId: string
  path: string
  sha256: string
  references: number
  referencesUsed: string[]
}

export interface ImageService {
  generate(input: ImageGenerateInput): Promise<ImageGenerateResult>
}

interface StoredImage {
  path: string
  sha256: string
  bytes: number
  /** 阶段图归属；普通资产图没有该字段 */
  phaseId?: string
  /** 场景四视图角色：main / reverse / top / oblique */
  viewRole?: string
}

function parseFeatureRecord(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function absoluteReference(projectPath: string, ref: string): string {
  const trimmed = ref.trim()
  return isAbsolute(trimmed) ? resolve(trimmed) : resolve(projectPath, trimmed)
}

function referenceKey(absolutePath: string): string {
  const normalized = absolutePath.replace(/\\/g, '/')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 按顺序合并多组参考图：绝对化 → 去重（Windows 忽略大小写）→ 截断到 max。
 * 显式参考图排在前面，segment cast 派生图补在后面。
 */
export function mergeReferences(projectPath: string, groups: string[][], max = MAX_IMAGE_REFERENCES): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    for (const ref of group) {
      if (typeof ref !== 'string' || !ref.trim()) continue
      const abs = absoluteReference(projectPath, ref)
      const key = referenceKey(abs)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(abs)
      if (out.length >= max) return out
    }
  }
  return out
}

/** segment cast 的隐式参考：每个 cast 资产取第一张图。段号只在集内唯一，必须按集解析。 */
function castReferences(
  db: DatabaseSync,
  projectPath: string,
  segmentNo: number,
  episodeId?: string
): string[] {
  const ref = resolveSegmentRef(db, segmentNo, episodeId)
  if (!ref) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
  const seg = db.prepare('SELECT id, "cast" FROM segment WHERE id = ?').get(ref.id) as
    | { id: string; cast: string | null }
    | undefined
  if (!seg) throw appError('validate', 'NOT_FOUND', `找不到第 ${segmentNo} 段`)
  const cast = seg.cast ? (JSON.parse(seg.cast) as string[]) : []
  const out: string[] = []
  for (const id of cast) {
    const a = db.prepare('SELECT images FROM asset WHERE id = ?').get(id) as { images: string | null } | undefined
    const images = a?.images ? (JSON.parse(a.images) as StoredImage[]) : []
    const first = images[0]
    if (first) out.push(join(projectPath, first.path))
  }
  return out
}

export function createImageService(deps: {
  getDb: (path: string) => DatabaseSync | null
  onUsage?: (info: {
    projectPath: string
    assetId: string
    provider: string
    references: number
    /** 生成时所在的集；没有集上下文时为 null */
    episodeId: string | null
  }) => void
}): ImageService {
  return {
    async generate({ projectPath, prompt, segmentNo, episodeId, references: explicit, kind = 'generated', name, phaseId, viewRole, subdir, appendStyle = true, size, ratio, provider }) {
      const db = deps.getDb(projectPath)
      if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
      if (!prompt.trim()) throw appError('validate', 'VALIDATION', '提示词不能为空')
      // 道具图只画物品本身：去掉环境从句并强制白底/无桌面约束，避免把桌子带进画面
      const rawPrompt = kind === 'prop' ? buildPropPrompt(prompt) : prompt
      const style = kind === 'character' ? null : readStoryStyle(db)
      const effectivePrompt = style && appendStyle ? `${style.prompt}\n${rawPrompt}` : rawPrompt
      const project = db.prepare('SELECT id, aspect FROM project LIMIT 1').get() as
        | { id: string; aspect: string | null }
        | undefined
      if (!project) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
      // 场景图跟随项目画幅（人物/道具不变）：横构图更接近真实空间，模型更稳
      const sceneRatio = kind === 'scene' ? (project.aspect ?? '16:9') : undefined
      const finalRatio = ratio ?? sceneRatio
      const finalSize = size ?? (kind === 'scene' ? '2K' : undefined)

      const explicitRefs = (explicit ?? []).map((r) => r.trim()).filter(Boolean)
      for (const ref of explicitRefs) {
        const abs = absoluteReference(projectPath, ref)
        if (!existsSync(abs)) throw appError('validate', 'NOT_FOUND', `参考图不存在：${ref}`)
      }

      // 显式参考图优先，segment cast 派生图补位；去重后最多 9 张
      const implicit = segmentNo ? castReferences(db, projectPath, segmentNo, episodeId) : []
      const styleRefs = style?.referencePath && existsSync(absoluteReference(projectPath, style.referencePath))
        ? [style.referencePath]
        : []
      const referencesUsed = mergeReferences(projectPath, [explicitRefs, implicit, styleRefs])

      const result = await provider.generate({
        prompt: effectivePrompt,
        references: referencesUsed,
        ...(finalSize ? { size: finalSize } : {}),
        ...(finalRatio ? { ratio: finalRatio } : {})
      })
      if (!result.ok) throw result.error

      const sha = createHash('sha256').update(result.data.bytes).digest('hex')
      const dir = join(projectPath, '资产', subdir ?? 'generated')
      mkdirSync(dir, { recursive: true })
      const ext = result.data.mime === 'image/jpeg' ? '.jpg' : '.png'
      const file = join(dir, `${sha.slice(0, 8)}${ext}`)
      writeFileSync(file, result.data.bytes)

      const rel = file.slice(projectPath.length + 1).replace(/\\/g, '/')
      const assetName = (name ?? '').trim() || (segmentNo ? `生成-第${segmentNo}段` : '生成图')
      const existing = db
        .prepare('SELECT id, images, features FROM asset WHERE project_id = ? AND kind = ? AND name = ?')
        .get(project.id, kind, assetName) as { id: string; images: string | null; features: string | null } | undefined
      const images: StoredImage[] = existing?.images ? (JSON.parse(existing.images) as StoredImage[]) : []
      // 同名资产直接追加（角色设定图挂到人设图；场景/道具按名字累积参考图）
      images.push({
        path: rel,
        sha256: sha,
        bytes: result.data.bytes.length,
        ...(phaseId ? { phaseId } : {}),
        ...(viewRole ? { viewRole } : {})
      })

      const id = existing?.id ?? randomUUID()
      // 保留已有 features（尤其 features.phases / 夜图 baseAssetId），只覆盖本次生成相关字段
      const features = {
        ...parseFeatureRecord(existing?.features),
        prompt: effectivePrompt,
        provider: provider.id,
        references: referencesUsed.length,
        kind,
        ...(segmentNo ? { segmentNo } : {}),
        ...(phaseId ? { lastPhaseId: phaseId } : {}),
        ...(viewRole ? { lastViewRole: viewRole } : {}),
        ...(size ? { size } : {}),
        ...(ratio ? { ratio } : {})
      }
      if (existing) {
        db.prepare('UPDATE asset SET images = ?, features = ?, status = ? WHERE id = ?').run(
          JSON.stringify(images),
          JSON.stringify(features),
          'ready',
          id
        )
      } else {
        db.prepare(
          'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
        ).run(id, project.id, kind, assetName, JSON.stringify([]), JSON.stringify(images), JSON.stringify(features), 'ready')
      }
      commitAll(projectPath, `[⑤资产] 生成: ${kind}/${assetName} ← ${rel}（参考 ${referencesUsed.length}）`)
      deps.onUsage?.({
        projectPath,
        assetId: id,
        provider: provider.id,
        references: referencesUsed.length,
        episodeId: episodeId ?? null
      })
      return { assetId: id, path: rel, sha256: sha, references: referencesUsed.length, referencesUsed }
    }
  }
}
