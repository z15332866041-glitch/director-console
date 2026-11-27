import { NARRATOR_NAME } from '@dc/core'
import { PHASE_AUTO_LIMITS, parsePhases, sanitizePropPrompt } from '@dc/contracts'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  buildNightScenePrompt,
  nightSceneName,
  sceneNeedsNight,
  sceneIsNightOnly,
  sceneTimeOfDay
} from '@dc/contracts'
import type { Phase, ScriptExtraction, ScriptPhase } from '@dc/contracts'

/**
 * 抽取结果 → 资产表同步（只写提示词/阶段，不生成图片）：
 * - 场景：kind=scene、name=场景名，features.prompt 存基准（白天）提示词；
 * - 夜场景：额外建 `场景名·夜`（variant=night），features.baseAssetId 指向基准资产；
 * - 道具：kind=prop、name=物品名，features.prompt 存物品提示词；
 * - 阶段树：角色/场景的 phases 写进 features.phases，按 name 对应，保留已有阶段与手改，不覆盖。
 *
 * 没有 prompt 的旧抽取结果不会新建场景/道具资产；但只要有 phases，角色/场景资产仍会建出来，
 * 这样「无图也能看到阶段树」。
 */
export interface ExtractionAssetSyncResult {
  scenes: number
  props: number
  nightVariants: number
  updated: number
  /** 新建的角色资产数（有阶段但还没图） */
  characters: number
  /** 本次新增的阶段数 */
  phases: number
}

interface AssetRow {
  id: string
  name: string
  features: string | null
}

function projectId(db: DatabaseSync): string | null {
  const row = db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string } | undefined
  return row?.id ?? null
}

export function parseAssetFeatures(raw: unknown): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * 名字归一：空白、全角/半角括号、大小写差异不算新资产。
 * LLM 每次拆解都可能多打一个空格或换个括号，精确匹配会把它们当成两条。
 * 这里只做「写法差异」的归一，不做语义合并——「门店外」和「门店内」仍然是两个场景。
 */
export function normalizeAssetName(name: string): string {
  return name
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

function findAsset(db: DatabaseSync, pid: string, kind: string, name: string): AssetRow | undefined {
  const exact = db
    .prepare('SELECT id, name, features FROM asset WHERE project_id = ? AND kind = ? AND name = ?')
    .get(pid, kind, name) as AssetRow | undefined
  if (exact) return exact
  const key = normalizeAssetName(name)
  if (!key) return undefined
  const rows = db
    .prepare('SELECT id, name, features FROM asset WHERE project_id = ? AND kind = ?')
    .all(pid, kind) as unknown as AssetRow[]
  return rows.find((row) => normalizeAssetName(String(row.name)) === key)
}

function createAsset(
  db: DatabaseSync,
  pid: string,
  kind: 'character' | 'scene' | 'prop',
  name: string,
  features: Record<string, unknown>
): string {
  const id = randomUUID()
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, pid, kind, name, JSON.stringify([]), JSON.stringify([]), JSON.stringify(features), 'missing')
  return id
}

/** 只改给定字段，保留已生成的图片、别名与用户手填的其他 features。 */
function mergeFeatures(db: DatabaseSync, row: AssetRow, patch: Record<string, unknown>): boolean {
  const current = parseAssetFeatures(row.features)
  let changed = false
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (JSON.stringify(current[key]) === JSON.stringify(value)) continue
    current[key] = value
    changed = true
  }
  if (!changed) return false
  db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(JSON.stringify(current), row.id)
  return true
}

/** 角色重要度：NPC 自动阶段上限 2，其余 9（手动阶段不受此限，也不会被回删）。 */
function characterPhaseLimit(db: DatabaseSync, name: string): number {
  const row = db.prepare('SELECT importance FROM character WHERE name = ?').get(name) as
    | { importance: string | null }
    | undefined
  return row?.importance === 'npc' ? PHASE_AUTO_LIMITS.npc : PHASE_AUTO_LIMITS.character
}

/**
 * 合并抽取阶段：
 * - 按 name 对应，已有阶段（含手改）原样保留，不覆盖；
 * - 只新增本次多出来的阶段，且新增数量不超过剩余自动上限；
 * - 父阶段没被保留时不造悬空子阶段；父阶段晚于子阶段出现时也能正确挂上。
 */
export function mergeExtractionPhases(
  existing: Phase[],
  incoming: ScriptPhase[],
  limit: number,
  newId: () => string = () => randomUUID()
): { phases: Phase[]; added: number } {
  const phases: Phase[] = existing.map((phase) => ({ ...phase }))
  const byName = new Map<string, Phase>()
  for (const phase of phases) {
    if (!byName.has(phase.name)) byName.set(phase.name, phase)
  }
  let nextOrder = phases.reduce((max, phase) => Math.max(max, phase.order + 1), 0)
  let added = 0
  const pending = incoming
    .map((raw) => ({
      name: raw.name.trim(),
      prompt: (raw.prompt ?? '').trim(),
      parentName: (raw.parentName ?? '').trim(),
      trigger: (raw.trigger ?? '').trim()
    }))
    .filter((item) => item.name && item.prompt)

  // 多轮：父阶段可能排在子阶段后面；父阶段最终没被加进来（超限/缺失）的子阶段丢弃
  let progressed = true
  while (progressed && added < limit) {
    progressed = false
    for (const item of pending) {
      if (added >= limit) break
      if (byName.has(item.name)) continue
      const needsParent = item.parentName && item.parentName !== item.name
      if (needsParent && !byName.has(item.parentName)) continue
      const id = newId()
      const parent = needsParent ? byName.get(item.parentName) : undefined
      const phase: Phase = {
        id,
        name: item.name,
        order: nextOrder++,
        prompt: item.prompt,
        ...(parent ? { parentId: parent.id } : {}),
        ...(item.trigger ? { trigger: item.trigger } : {})
      }
      phases.push(phase)
      byName.set(item.name, phase)
      added++
      progressed = true
    }
  }

  return { phases, added }
}

export function syncExtractionAssets(
  db: DatabaseSync,
  extraction: ScriptExtraction,
  options: { autoLimits?: boolean } = {}
): ExtractionAssetSyncResult {
  const autoLimits = options.autoLimits !== false
  const pid = projectId(db)
  if (!pid) return { scenes: 0, props: 0, nightVariants: 0, updated: 0, characters: 0, phases: 0 }
  let scenes = 0
  let props = 0
  let nightVariants = 0
  let updated = 0
  let characters = 0
  let phasesAdded = 0

  // 角色阶段树：没有阶段就完全不碰角色资产（保持旧行为）
  for (const character of extraction.characters) {
    const name = character.name.trim()
    // 旁白只给音色，没有外形变化，不做阶段树
    if (!name || name === NARRATOR_NAME) continue
    const incoming = character.phases ?? []
    if (incoming.length === 0) continue
    const base = findAsset(db, pid, 'character', name)
    const existingPhases = base ? parsePhases(parseAssetFeatures(base.features)['phases']) : []
    // 自动抽取套上限（NPC 2 / 其余 9）；手动保存不限制（软限），已有的手动阶段也永不回删
    const cap = autoLimits ? characterPhaseLimit(db, name) : Number.POSITIVE_INFINITY
    const limit = autoLimits ? Math.max(0, cap - existingPhases.length) : Number.POSITIVE_INFINITY
    const merged = mergeExtractionPhases(existingPhases, incoming, limit)
    if (!base) {
      createAsset(db, pid, 'character', name, {
        kind: 'character',
        source: 'extraction',
        phases: merged.phases
      })
      characters++
      phasesAdded += merged.added
      continue
    }
    if (mergeFeatures(db, base, { phases: merged.phases })) {
      updated++
      phasesAdded += merged.added
    }
  }

  for (const scene of extraction.scenes) {
    const name = scene.name.trim()
    if (!name) continue
    const prompt = (scene.prompt ?? '').trim()
    const timeOfDay = sceneTimeOfDay(scene)
    // 只有夜景的场景：直接用夜景提示词生成基准图，不再额外造一张 `·夜` 变体
    const nightOnly = sceneIsNightOnly(scene)
    const basePrompt = nightOnly ? `${prompt}（夜景：夜晚光线与灯光，建筑与陈设位置不变）` : prompt
    let base = findAsset(db, pid, 'scene', name)
    if (prompt) {
      const baseFeatures = {
        prompt: basePrompt,
        timeOfDay: nightOnly ? ['night'] : timeOfDay,
        kind: 'scene',
        source: 'extraction'
      }
      if (!base) {
        createAsset(db, pid, 'scene', name, baseFeatures)
        scenes++
        base = findAsset(db, pid, 'scene', name)
      } else if (mergeFeatures(db, base, baseFeatures)) {
        updated++
      }
    } else if (!base && (scene.phases?.length ?? 0) > 0) {
      // 没有场景提示词但有阶段：仍然建资产，让阶段树可见（生成时会提示补提示词）
      createAsset(db, pid, 'scene', name, { kind: 'scene', source: 'extraction' })
      scenes++
      base = findAsset(db, pid, 'scene', name)
    }
    if (!base) continue

    const incoming = scene.phases ?? []
    if (incoming.length > 0) {
      const existingPhases = parsePhases(parseAssetFeatures(base.features)['phases'])
      const limit = autoLimits
        ? Math.max(0, PHASE_AUTO_LIMITS.scene - existingPhases.length)
        : Number.POSITIVE_INFINITY
      const merged = mergeExtractionPhases(existingPhases, incoming, limit)
      if (mergeFeatures(db, base, { phases: merged.phases })) {
        updated++
        phasesAdded += merged.added
      }
    }

    if (sceneNeedsNight(scene) && !nightOnly) {
      const variantName = nightSceneName(name)
      const variant = findAsset(db, pid, 'scene', variantName)
      const nightFeatures = {
        prompt: buildNightScenePrompt(prompt),
        variant: 'night',
        baseAssetId: base.id,
        timeOfDay: ['night'],
        kind: 'scene',
        source: 'extraction'
      }
      if (!variant) {
        createAsset(db, pid, 'scene', variantName, nightFeatures)
        nightVariants++
      } else if (mergeFeatures(db, variant, nightFeatures)) {
        updated++
      }
    }
  }

  for (const prop of extraction.props ?? []) {
    const name = prop.name.trim()
    const rawPrompt = (prop.prompt ?? '').trim()
    const prompt = sanitizePropPrompt(rawPrompt)
    if (!name || !prompt) continue
    const scene = (prop.scene ?? '').trim()
    const features = { prompt, kind: 'prop', source: 'extraction', ...(scene ? { scene } : {}) }
    const existing = findAsset(db, pid, 'prop', name)
    if (!existing) {
      createAsset(db, pid, 'prop', name, features)
      props++
    } else if (mergeFeatures(db, existing, features)) {
      updated++
    }
  }

  return { scenes, props, nightVariants, updated, characters, phases: phasesAdded }
}
