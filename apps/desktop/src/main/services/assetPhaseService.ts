import type { DatabaseSync } from 'node:sqlite'
import { PHASE_IMAGES_FEATURE, appError } from '@dc/contracts'
import type { Phase, PhaseAssetKind } from '@dc/contracts'
import { buildPhaseImagePrompt, phaseTreeOrder } from '@dc/core'
import { buildStorySettingPrompt, readStorySetting, readStoryStyle } from './storySetting'
import { parseAssetFeatures } from './extractionAssetSync'
import { latestPhaseImage, readAssetPhases } from './assetPhaseRefs'
import { commitAll } from './workspaceService'
import type { ImageGenProvider, ImageGenerateResult, ImageService } from './imageService'

export interface StoredPhaseImage {
  path: string
  sha256: string
  bytes: number
  phaseId?: string
}

interface AssetRow {
  id: string
  kind: string
  name: string
  images: StoredPhaseImage[]
  features: Record<string, unknown>
}

export interface PhaseGenerationInput {
  projectPath: string
  kind: PhaseAssetKind
  /** 资产名（角色名 / 场景名，与 asset.name 一致） */
  name: string
  phaseId: string
  /** 用户额外勾选的参考图（项目相对或绝对路径）；排在父阶段图之后 */
  references?: string[]
  /** 生成时所在的集：只用于用量台账归属，资产库全剧共享 */
  episodeId?: string
  /** 显式覆盖画幅（如 4:3）；不传按 imageService 默认 */
  ratio?: string
  /** 显式覆盖分辨率（1K/2K/4K）；不传按 imageService 默认 */
  size?: string
  provider: ImageGenProvider
}

export interface PhaseGenerationResult {
  assetId: string
  kind: PhaseAssetKind
  name: string
  phaseId: string
  phaseName: string
  parentPhaseId?: string
  parentPhaseName?: string
  path: string
  sha256: string
  references: number
  referencesUsed: string[]
}

export interface PhaseGenerationProgress {
  index: number
  total: number
  phaseId: string
  phaseName: string
  status: 'generated' | 'failed' | 'skipped'
}

export interface PhaseTreeItem {
  phaseId: string
  phaseName: string
  status: 'generated' | 'failed' | 'skipped'
  path?: string
  message?: string
}

export interface PhaseTreeSummary {
  total: number
  generated: number
  failed: number
  skipped: number
  items: PhaseTreeItem[]
}

export interface PhaseTreeInput {
  projectPath: string
  kind: PhaseAssetKind
  name: string
  references?: string[]
  /** 生成时所在的集：只用于用量台账归属 */
  episodeId?: string
  /** 显式覆盖画幅（如 4:3）；不传按 imageService 默认 */
  ratio?: string
  /** 显式覆盖分辨率（1K/2K/4K）；不传按 imageService 默认 */
  size?: string
  provider: ImageGenProvider
  onProgress?: (progress: PhaseGenerationProgress) => void
}

/** 手动维护阶段树的单项（order 由服务端按树序重排，避免手改出乱序/悬空）。 */
export interface PhaseSaveItem {
  id: string
  name: string
  parentId?: string
  prompt: string
  trigger?: string
}

export interface PhaseSaveInput {
  projectPath: string
  assetId: string
  phases: PhaseSaveItem[]
  /** 手动封面阶段；空/不传 = 用根阶段图作封面 */
  coverPhaseId?: string | null
}

export interface PhaseSaveResult {
  assetId: string
  phases: Phase[]
  coverPhaseId?: string
}

export interface AssetPhaseService {
  generatePhase(input: PhaseGenerationInput): Promise<PhaseGenerationResult>
  /** 批量一键生成：按阶段树串行（先根后子），失败不中断 */
  generateTree(input: PhaseTreeInput): Promise<PhaseTreeSummary>
  /** 手动阶段树保存：加/改名/改提示词与触发词/删（有子阶段拒绝）；同时维护封面与阶段图索引 */
  savePhases(input: PhaseSaveInput): PhaseSaveResult
}

function kindLabel(kind: PhaseAssetKind): string {
  return kind === 'character' ? '角色' : '场景'
}

function parseImages(raw: string | null | undefined): StoredPhaseImage[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as StoredPhaseImage[]) : []
  } catch {
    return []
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message: unknown }).message)
  return String(error)
}

/** 阶段图生成：根阶段文生图，子阶段以父阶段最新图为参考图（img2img）。 */
export function createAssetPhaseService(deps: {
  getDb: (path: string) => DatabaseSync | null
  images: ImageService
}): AssetPhaseService {
  function requireDb(projectPath: string): DatabaseSync {
    const db = deps.getDb(projectPath)
    if (!db) throw appError('local', 'PROJECT_NOT_FOUND', '请先打开项目')
    return db
  }

  function loadAsset(db: DatabaseSync, projectPath: string, kind: PhaseAssetKind, name: string): AssetRow {
    void projectPath
    const project = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
    if (!project) throw appError('local', 'DB_CORRUPTED', '项目库缺少 project 记录')
    const row = db
      .prepare('SELECT id, kind, name, images, features FROM asset WHERE project_id = ? AND kind = ? AND name = ?')
      .get(project.id, kind, name.trim()) as
      | { id: string; kind: string; name: string; images: string | null; features: string | null }
      | undefined
    if (!row) {
      throw appError(
        'validate',
        'NOT_FOUND',
        `找不到${kindLabel(kind)}资产「${name}」：请先在剧本页抽取${kindLabel(kind)}，或到资产页新建该${kindLabel(kind)}`
      )
    }
    return {
      id: row.id,
      kind: row.kind,
      name: row.name,
      images: parseImages(row.images),
      features: parseAssetFeatures(row.features)
    }
  }

  /** 把阶段图记到 features.phaseImages，便于 UI/后续选图知道每个阶段的最新图。 */
  function recordPhaseImage(db: DatabaseSync, assetId: string, phaseId: string, path: string): void {
    const row = db.prepare('SELECT features FROM asset WHERE id = ?').get(assetId) as
      | { features: string | null }
      | undefined
    if (!row) return
    const features = parseAssetFeatures(row.features)
    const raw = features[PHASE_IMAGES_FEATURE]
    const current = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
    features[PHASE_IMAGES_FEATURE] = { ...current, [phaseId]: path }
    db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(JSON.stringify(features), assetId)
  }

  function findPhase(phases: Phase[], phaseId: string): Phase {
    const phase = phases.find((item) => item.id === phaseId)
    if (!phase) {
      throw appError('validate', 'NOT_FOUND', `找不到阶段：${phaseId}（阶段可能已被重新抽取，请刷新后再试）`)
    }
    return phase
  }

  /** 校验手动阶段图：id 唯一、父阶段存在、无自环/环；删除父阶段但留下子阶段会被父引用检查拦下。 */
  function validatePhaseGraph(items: PhaseSaveItem[]): void {
    const byId = new Map<string, PhaseSaveItem>()
    for (const item of items) {
      const id = item.id.trim()
      if (!id) throw appError('validate', 'VALIDATION', '阶段 id 不能为空')
      if (byId.has(id)) throw appError('validate', 'VALIDATION', `阶段 id 重复：${id}`)
      if (!item.name.trim()) throw appError('validate', 'VALIDATION', '阶段名不能为空')
      byId.set(id, item)
    }
    for (const item of items) {
      const parentId = item.parentId?.trim()
      if (!parentId) continue
      if (parentId === item.id) throw appError('validate', 'VALIDATION', `阶段「${item.name}」不能把自己当父阶段`)
      if (!byId.has(parentId)) {
        throw appError('validate', 'VALIDATION', `阶段「${item.name}」的父阶段不存在（有子阶段时不能删除父阶段）`)
      }
    }
    for (const item of items) {
      const seen = new Set<string>([item.id])
      let current = item
      while (current.parentId) {
        const parentId = current.parentId
        if (seen.has(parentId)) {
          throw appError('validate', 'VALIDATION', `阶段树存在环：${item.name}`)
        }
        seen.add(parentId)
        const parent = byId.get(parentId)
        if (!parent) break
        current = parent
      }
    }
  }

  function savePhases(input: PhaseSaveInput): PhaseSaveResult {
    const db = requireDb(input.projectPath)
    const row = db.prepare('SELECT id, kind, name, features FROM asset WHERE id = ?').get(input.assetId) as
      | { id: string; kind: string; name: string; features: string | null }
      | undefined
    if (!row) throw appError('validate', 'NOT_FOUND', '找不到资产')
    if (row.kind !== 'character' && row.kind !== 'scene') {
      throw appError('validate', 'VALIDATION', '只有角色/场景资产支持阶段树')
    }
    const items: PhaseSaveItem[] = input.phases.map((item) => ({
      id: item.id.trim(),
      name: item.name.trim(),
      ...(item.parentId?.trim() ? { parentId: item.parentId.trim() } : {}),
      prompt: item.prompt ?? '',
      ...(item.trigger?.trim() ? { trigger: item.trigger.trim() } : {})
    }))
    validatePhaseGraph(items)

    // 以树序重排 order：父阶段永远排在子阶段前面，手改不会打乱生成顺序
    const ordered = phaseTreeOrder(items.map((item, index) => ({ ...item, order: index })))
    const phases: Phase[] = ordered.map((item, index) => ({
      id: item.id,
      name: item.name,
      order: index,
      prompt: item.prompt ?? '',
      ...(item.parentId ? { parentId: item.parentId } : {}),
      ...(item.trigger ? { trigger: item.trigger } : {})
    }))

    const coverPhaseId = input.coverPhaseId?.trim() ?? ''
    if (coverPhaseId && !phases.some((phase) => phase.id === coverPhaseId)) {
      throw appError('validate', 'VALIDATION', '封面阶段不在阶段树里')
    }

    const features = parseAssetFeatures(row.features)
    features['phases'] = phases
    // 阶段图索引只保留仍存在的阶段；被删除阶段的图仍留在 images 里，UI 按「未分组」展示
    const rawPhaseImages = features[PHASE_IMAGES_FEATURE]
    const phaseImages =
      rawPhaseImages && typeof rawPhaseImages === 'object' && !Array.isArray(rawPhaseImages)
        ? { ...(rawPhaseImages as Record<string, string>) }
        : {}
    const alive = new Set(phases.map((phase) => phase.id))
    for (const key of Object.keys(phaseImages)) {
      if (!alive.has(key)) delete phaseImages[key]
    }
    features[PHASE_IMAGES_FEATURE] = phaseImages
    if (coverPhaseId) features['coverPhaseId'] = coverPhaseId
    else delete features['coverPhaseId']

    db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(JSON.stringify(features), input.assetId)
    commitAll(input.projectPath, `[⑤资产] 阶段: ${row.kind}/${row.name}（${phases.length}）`)
    return { assetId: input.assetId, phases, ...(coverPhaseId ? { coverPhaseId } : {}) }
  }

  async function generateOne(input: {
    db: DatabaseSync
    projectPath: string
    asset: AssetRow
    phaseId: string
    explicit: string[]
    /** 用量台账归属的集；不传 = 无集上下文 */
    episodeId?: string
    /** 显式覆盖画幅/分辨率；不传按 imageService 默认 */
    ratio?: string
    size?: string
    provider: ImageGenProvider
  }): Promise<PhaseGenerationResult> {
    const { db, projectPath, asset } = input
    const kind = asset.kind as PhaseAssetKind
    const phases = readAssetPhases(asset.features)
    const phase = findPhase(phases, input.phaseId)
    if (!phase.prompt.trim()) {
      throw appError('validate', 'VALIDATION', `阶段「${phase.name}」缺少提示词，请先在资产页补上阶段提示词`)
    }

    let parent: Phase | undefined
    let parentImage: StoredPhaseImage | null = null
    if (phase.parentId) {
      parent = phases.find((item) => item.id === phase.parentId)
      if (!parent) {
        throw appError('validate', 'VALIDATION', `阶段「${phase.name}」的父阶段已不存在，请重新抽取或修正阶段树`)
      }
      parentImage = latestPhaseImage(asset.images, parent.id)
      if (!parentImage) {
        throw appError(
          'validate',
          'VALIDATION',
          `阶段「${phase.name}」需要父阶段「${parent.name}」的图作参考，请先生成父阶段「${parent.name}」的图`
        )
      }
    }

    // 根阶段：纯文生图（阶段 prompt + 全剧风格 + 故事设定）；子阶段：父图 img2img + 保持父阶段结构
    const prompt = buildPhaseImagePrompt({
      kind,
      phase,
      parent: parent ?? null,
      style: readStoryStyle(db)?.prompt ?? null,
      setting: buildStorySettingPrompt(readStorySetting(db))
    })
    const references = [
      ...(parentImage ? [parentImage.path] : []),
      ...input.explicit.filter((ref, index, all) => all.indexOf(ref) === index)
    ]

    const result: ImageGenerateResult = await deps.images.generate({
      projectPath,
      prompt,
      kind,
      name: asset.name,
      references,
      phaseId: phase.id,
      ...(input.ratio ? { ratio: input.ratio } : {}),
      ...(input.size ? { size: input.size } : {}),
      ...(input.episodeId ? { episodeId: input.episodeId } : {}),
      // 风格已拼进 buildPhaseImagePrompt，避免 imageService 再前置一次
      appendStyle: false,
      provider: input.provider
    })
    recordPhaseImage(db, asset.id, phase.id, result.path)
    return {
      assetId: asset.id,
      kind,
      name: asset.name,
      phaseId: phase.id,
      phaseName: phase.name,
      ...(parent ? { parentPhaseId: parent.id, parentPhaseName: parent.name } : {}),
      path: result.path,
      sha256: result.sha256,
      references: result.references,
      referencesUsed: result.referencesUsed
    }
  }

  return {
    savePhases,

    async generatePhase(input) {
      const db = requireDb(input.projectPath)
      const asset = loadAsset(db, input.projectPath, input.kind, input.name)
      const explicit = (input.references ?? []).map((ref) => ref.trim()).filter(Boolean)
      return generateOne({
        db,
        projectPath: input.projectPath,
        asset,
        phaseId: input.phaseId,
        explicit,
        ...(input.ratio ? { ratio: input.ratio } : {}),
        ...(input.size ? { size: input.size } : {}),
        ...(input.episodeId ? { episodeId: input.episodeId } : {}),
        provider: input.provider
      })
    },

    async generateTree(input) {
      const db = requireDb(input.projectPath)
      const initial = loadAsset(db, input.projectPath, input.kind, input.name)
      const phases = readAssetPhases(initial.features)
      if (phases.length === 0) {
        throw appError(
          'validate',
          'VALIDATION',
          `「${initial.name}」还没有阶段，请先在剧本页抽取阶段，或在资产页手动添加阶段`
        )
      }
      const ordered = phaseTreeOrder(phases)
      const explicit = (input.references ?? []).map((ref) => ref.trim()).filter(Boolean)
      const items: PhaseTreeItem[] = []
      let generated = 0
      let failed = 0
      let skipped = 0
      for (let i = 0; i < ordered.length; i++) {
        const phase = ordered[i]!
        const total = ordered.length
        // 每轮重新读资产：父阶段刚生成的图要立刻能被下一层子阶段用上
        const asset = loadAsset(db, input.projectPath, input.kind, initial.name)
        if (latestPhaseImage(asset.images, phase.id)) {
          skipped++
          items.push({ phaseId: phase.id, phaseName: phase.name, status: 'skipped', message: '已有阶段图' })
          input.onProgress?.({ index: i + 1, total, phaseId: phase.id, phaseName: phase.name, status: 'skipped' })
          continue
        }
        try {
          const result = await generateOne({
            db,
            projectPath: input.projectPath,
            asset,
            phaseId: phase.id,
            explicit,
            ...(input.ratio ? { ratio: input.ratio } : {}),
            ...(input.size ? { size: input.size } : {}),
            ...(input.episodeId ? { episodeId: input.episodeId } : {}),
            provider: input.provider
          })
          generated++
          items.push({ phaseId: phase.id, phaseName: phase.name, status: 'generated', path: result.path })
          input.onProgress?.({ index: i + 1, total, phaseId: phase.id, phaseName: phase.name, status: 'generated' })
        } catch (error) {
          // 单张失败不中断整棵树；子阶段会因父阶段没图在下一轮报中文阻塞
          failed++
          items.push({ phaseId: phase.id, phaseName: phase.name, status: 'failed', message: errorMessage(error) })
          input.onProgress?.({ index: i + 1, total, phaseId: phase.id, phaseName: phase.name, status: 'failed' })
        }
      }
      return { total: ordered.length, generated, failed, skipped, items }
    }
  }
}
