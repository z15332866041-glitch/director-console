import type { DatabaseSync } from 'node:sqlite'
import { ScriptStructuredSchema } from '@dc/contracts'

/**
 * 段场景推断（v14）：解决旧项目 `segment.scene` 为空、但剧本/分镜/资产里其实有场景的情况。
 *
 * 回退顺序（运行时解析与迁移回填共用同一条链路）：
 *   1. 该段第一个 shot 的 scene_index → 剧本 scenes 名字；
 *   2. 段文本（最新提示词 + 镜头画面/台词）里出现场景资产名（或足够长的名称片段）；
 *   3. 第一个有台词的镜头能对上剧本某一场 → 取该场的场景名；
 * 都没有返回 null，由调用方按 blocking 处理。
 *
 * 只读 DB，不写库；返回的名字可能是剧本场景名而不是资产名，
 * 由 resolveSegmentScene 继续按资产名做精确/包含匹配。
 */

export interface InferredScene {
  scene: string
  source: 'shot_scene_index' | 'text_asset' | 'scene_line'
}

interface ShotRow {
  no: number
  visual: string | null
  line: string | null
  scene_index: number | null
}

interface ScriptSceneRow {
  name: string
  title: string
  text: string
}

interface ScriptDialogueRow {
  sceneIndex: number
  text: string
}

interface ScriptInfo {
  names: string[]
  scenes: ScriptSceneRow[]
  dialogue: ScriptDialogueRow[]
}

const SCENE_TITLE = /^第\s*\d+\s*场\s*(.+)$/

/** 从「第3场 出租屋客厅 · 夜 · 内」里取「出租屋客厅」；格式不符就原样返回。 */
export function sceneNameOfTitle(title: string): string {
  const text = title.trim()
  const rest = SCENE_TITLE.exec(text)?.[1]?.trim()
  if (!rest) return text
  return rest.split(/[·・|｜]/)[0]?.trim() || text
}

/** 去掉空白与中英文标点，只留可比较的正文。 */
function normalize(value: string): string {
  return value
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？""''《》〈〉【】()（）·.,!?;:'"\-—…~～]/g, '')
    .toLowerCase()
}

function episodeScoped(db: DatabaseSync, segmentId: string): { projectId: string; episodeId: string | null } | null {
  const row = db.prepare('SELECT project_id, episode_id FROM segment WHERE id = ?').get(segmentId) as
    | { project_id: string; episode_id: string | null }
    | undefined
  return row ? { projectId: row.project_id, episodeId: row.episode_id } : null
}

function scriptInfoOf(db: DatabaseSync, segmentId: string): ScriptInfo {
  const ref = episodeScoped(db, segmentId)
  if (!ref) return { names: [], scenes: [], dialogue: [] }
  const row = db
    .prepare(
      `SELECT structured FROM script_doc
       WHERE project_id = ? AND (episode_id IS NULL OR episode_id = ?) AND structured IS NOT NULL
       ORDER BY rowid DESC LIMIT 1`
    )
    .get(ref.projectId, ref.episodeId) as { structured: string } | undefined
  if (!row?.structured) return { names: [], scenes: [], dialogue: [] }
  let parsed: ReturnType<typeof ScriptStructuredSchema.parse>
  try {
    parsed = ScriptStructuredSchema.parse(JSON.parse(row.structured))
  } catch {
    return { names: [], scenes: [], dialogue: [] }
  }
  const names = (parsed.extraction?.scenes ?? []).map((scene) => scene.name.trim()).filter(Boolean)
  const scenes = (parsed.scenes ?? [])
    .map((scene) => ({
      name: sceneNameOfTitle(scene.title),
      title: scene.title,
      text: scene.text
    }))
    .filter((scene) => scene.name)
  return {
    names,
    scenes,
    dialogue: (parsed.extraction?.dialogue ?? []).map((line) => ({ sceneIndex: line.sceneIndex, text: line.text }))
  }
}

function sceneAssetsOf(db: DatabaseSync): string[] {
  const rows = db.prepare("SELECT name, images FROM asset WHERE kind = 'scene'").all() as {
    name: string
    images: string | null
  }[]
  const names: string[] = []
  for (const row of rows) {
    let count = 0
    try {
      const images = row.images ? (JSON.parse(row.images) as unknown[]) : []
      count = Array.isArray(images) ? images.length : 0
    } catch {
      count = 0
    }
    if (count > 0 && row.name.trim()) names.push(row.name.trim())
  }
  return names
}

/** 直接命中完整资产名；否则允许前缀/后缀片段（>=3 字且覆盖名称 60%），避免「客厅」这种两字误配。 */
function matchAssetByText(text: string, assetNames: string[]): string | null {
  const haystack = normalize(text)
  if (!haystack) return null
  let best: { name: string; weight: number } | null = null
  for (const name of assetNames) {
    const needle = normalize(name)
    if (!needle) continue
    if (haystack.includes(needle)) {
      if (!best || needle.length > best.weight) best = { name, weight: needle.length }
      continue
    }
    for (let length = needle.length - 1; length >= 3; length--) {
      if (length / needle.length < 0.6) break
      const prefix = needle.slice(0, length)
      const suffix = needle.slice(-length)
      const hit = haystack.includes(prefix) ? prefix : haystack.includes(suffix) ? suffix : null
      if (!hit) continue
      if (!best || hit.length > best.weight) best = { name, weight: hit.length }
      break
    }
  }
  return best?.name ?? null
}

function shotsOf(db: DatabaseSync, segmentId: string): ShotRow[] {
  return db
    .prepare('SELECT no, visual, line, scene_index FROM shot WHERE segment_id = ? ORDER BY no')
    .all(segmentId) as unknown as ShotRow[]
}

function byShotSceneIndex(shots: ShotRow[], info: ScriptInfo): string | null {
  if (info.names.length === 0) return null
  const index = shots.find((shot) => shot.scene_index !== null && shot.scene_index !== undefined)?.scene_index
  if (index === null || index === undefined || !Number.isFinite(Number(index))) return null
  const value = Number(index)
  // 分镜 UI 的 sceneIndex 从 1 开始；LLM 抽取偶尔给 0。两种都兼容。
  const name = value <= 0 ? info.names[0] : (info.names[value - 1] ?? info.names[value])
  return name?.trim() || null
}

function segmentTextOf(db: DatabaseSync, segmentId: string, shots: ShotRow[]): string {
  const prompt = db
    .prepare('SELECT text FROM prompt_rev WHERE segment_id = ? ORDER BY rev DESC LIMIT 1')
    .get(segmentId) as { text: string } | undefined
  const shotText = shots.map((shot) => `${shot.visual ?? ''} ${shot.line ?? ''}`).join('\n')
  return `${prompt?.text ?? ''}\n${shotText}`
}

/** 台词能对上哪一场：先查整场剧本正文，再退回 dialogue.sceneIndex。 */
function byScriptLines(shots: ShotRow[], info: ScriptInfo): string | null {
  const lines = shots.map((shot) => shot.line?.trim() ?? '').filter(Boolean)
  for (const line of lines) {
    const needle = normalize(line)
    if (needle.length < 2) continue
    for (const scene of info.scenes) {
      if (normalize(scene.text).includes(needle)) return scene.name
    }
  }
  if (info.dialogue.length === 0 || info.names.length === 0) return null
  const zeroBased = info.dialogue.some((entry) => entry.sceneIndex === 0)
  for (const line of lines) {
    const needle = normalize(line)
    if (needle.length < 2) continue
    const hit = info.dialogue.find((entry) => {
      const text = normalize(entry.text)
      return text.length > 0 && (text.includes(needle) || needle.includes(text))
    })
    if (!hit) continue
    const at = zeroBased ? hit.sceneIndex : hit.sceneIndex - 1
    const name = info.names[at] ?? info.names[hit.sceneIndex]
    if (name?.trim()) return name.trim()
  }
  return null
}

/**
 * 推断一段的场景名。返回 source 便于迁移报告/诊断区分回退层级。
 * 不修改数据库；无法推断返回 null。
 */
export function inferSegmentScene(db: DatabaseSync, segmentId: string): InferredScene | null {
  const shots = shotsOf(db, segmentId)
  if (shots.length === 0) return null
  const info = scriptInfoOf(db, segmentId)

  const byIndex = byShotSceneIndex(shots, info)
  if (byIndex) return { scene: byIndex, source: 'shot_scene_index' }

  const byAsset = matchAssetByText(segmentTextOf(db, segmentId, shots), sceneAssetsOf(db))
  if (byAsset) return { scene: byAsset, source: 'text_asset' }

  const byLine = byScriptLines(shots, info)
  if (byLine) return { scene: byLine, source: 'scene_line' }

  return null
}

/** 迁移 v14：把 segment.scene 为空但有可推断场景的行一次性回填。返回回填条数。 */
export function backfillSegmentScenes(db: DatabaseSync): number {
  const rows = db
    .prepare("SELECT id FROM segment WHERE scene IS NULL OR trim(scene) = '' ORDER BY no")
    .all() as { id: string }[]
  let filled = 0
  const update = db.prepare('UPDATE segment SET scene = ? WHERE id = ?')
  for (const row of rows) {
    const inferred = inferSegmentScene(db, row.id)
    if (!inferred) continue
    update.run(inferred.scene, row.id)
    filled++
  }
  return filled
}
