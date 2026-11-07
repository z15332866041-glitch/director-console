import { sanitizePropPrompt } from '@dc/contracts'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  buildNightScenePrompt,
  nightSceneName,
  sceneNeedsNight,
  sceneIsNightOnly,
  sceneTimeOfDay
} from '@dc/contracts'
import type { ScriptExtraction } from '@dc/contracts'

/**
 * 抽取结果 → 资产表同步（只写提示词，不生成图片）：
 * - 场景：kind=scene、name=场景名，features.prompt 存基准（白天）提示词；
 * - 夜场景：额外建 `场景名·夜`（variant=night），features.baseAssetId 指向基准资产；
 * - 道具：kind=prop、name=物品名，features.prompt 存物品提示词。
 *
 * 没有 prompt 的旧抽取结果不会新建资产，避免给旧项目刷出一堆空场景/空道具。
 */
export interface ExtractionAssetSyncResult {
  scenes: number
  props: number
  nightVariants: number
  updated: number
}

interface AssetRow {
  id: string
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

function findAsset(db: DatabaseSync, pid: string, kind: string, name: string): AssetRow | undefined {
  return db
    .prepare('SELECT id, features FROM asset WHERE project_id = ? AND kind = ? AND name = ?')
    .get(pid, kind, name) as AssetRow | undefined
}

function createAsset(
  db: DatabaseSync,
  pid: string,
  kind: 'scene' | 'prop',
  name: string,
  features: Record<string, unknown>
): string {
  const id = randomUUID()
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(id, pid, kind, name, JSON.stringify([]), JSON.stringify([]), JSON.stringify(features), 'missing')
  return id
}

/** 只改提示词相关字段，保留已生成的图片、别名与用户手填的其他 features。 */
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

export function syncExtractionAssets(db: DatabaseSync, extraction: ScriptExtraction): ExtractionAssetSyncResult {
  const pid = projectId(db)
  if (!pid) return { scenes: 0, props: 0, nightVariants: 0, updated: 0 }
  let scenes = 0
  let props = 0
  let nightVariants = 0
  let updated = 0

  for (const scene of extraction.scenes) {
    const name = scene.name.trim()
    const prompt = (scene.prompt ?? '').trim()
    if (!name || !prompt) continue
    const timeOfDay = sceneTimeOfDay(scene)
    // 只有夜景的场景：直接用夜景提示词生成基准图，不再额外造一张 `·夜` 变体
    const nightOnly = sceneIsNightOnly(scene)
    const basePrompt = nightOnly ? `${prompt}（夜景：夜晚光线与灯光，建筑与陈设位置不变）` : prompt
    let base = findAsset(db, pid, 'scene', name)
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
    if (!base) continue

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

  return { scenes, props, nightVariants, updated }
}
