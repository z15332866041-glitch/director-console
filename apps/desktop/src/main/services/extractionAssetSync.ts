import { NARRATOR_NAME } from '@dc/core'
import { PHASE_AUTO_LIMITS, ScriptStructuredSchema, parsePhases, sanitizePropPrompt } from '@dc/contracts'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  buildNightScenePrompt,
  isNightSceneName,
  nightSceneName,
  sceneNeedsNight,
  sceneIsNightOnly,
  sceneTimeOfDay
} from '@dc/contracts'
import type { Phase, ScriptExtraction, ScriptPhase } from '@dc/contracts'

/**
 * 抽取结果 → 资产表同步（只写提示词/阶段，不生成图片）：
 * - 角色：每个非旁白角色都建 kind=character 资产（资产需求），features.appearance/prompt 存外形提示词；
 * - 场景：kind=scene、name=场景名，features.prompt 存基准（白天）提示词；
 * - 夜场景：额外建 `场景名·夜`（variant=night），features.baseAssetId 指向基准资产；
 * - 道具：kind=prop、name=物品名，features.prompt 存物品提示词；
 * - 阶段树：角色/场景的 phases 写进 features.phases，按 name 对应，保留已有阶段与手改，不覆盖。
 *
 * 没有 prompt 的旧抽取结果不会新建场景/道具资产；角色不受此限（角色资产行本身就是「缺人设图」的需求）。
 */
export interface ExtractionAssetSyncResult {
  scenes: number
  props: number
  nightVariants: number
  updated: number
  /** 新建的角色资产数（每个非旁白角色一条资产需求） */
  characters: number
  /** 本次新增的阶段数 */
  phases: number
  /** 清理掉的过期无图自动抽取占位资产数 */
  pruned: number
}

interface AssetRow {
  id: string
  kind: string
  name: string
  aliases: string | null
  images: string | null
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

function parseStringList(raw: unknown): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return Array.isArray(parsed) ? parsed.map((v) => String(v).trim()).filter(Boolean) : []
  } catch {
    return []
  }
}

function hasAnyImages(raw: unknown): boolean {
  if (!raw) return false
  try {
    const parsed = JSON.parse(String(raw)) as unknown
    return Array.isArray(parsed) && parsed.length > 0
  } catch {
    return false
  }
}

/**
 * 名字归一：空白、全角/半角括号、大小写差异不算新资产。
 */
export function normalizeAssetName(name: string): string {
  return name
    .replace(/[（]/g, '(')
    .replace(/[）]/g, ')')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

const OUTDOOR_RE = /(?:室外|户外|门外|门店外|门头外|正门外|门口外|院外|街头|街边|外景|外$)/
const INDOOR_RE = /(?:室内|屋内|店内|门内|房间内|屋里|店里|内景|里$|内$)/
const DIRECTION_PAIRS: [RegExp, RegExp][] = [
  [/前/, /后/],
  [/左/, /右/],
  [/上/, /下/],
  [/东/, /西/],
  [/南/, /北/],
  [/男/, /女/]
]
const COLOR_TOKENS = ['红', '橙', '黄', '绿', '青', '蓝', '紫', '黑', '白', '灰', '粉', '棕', '褐', '金', '银', '透明']

function extractColors(s: string): Set<string> {
  const out = new Set<string>()
  for (const token of COLOR_TOKENS) {
    if (s.includes(token)) out.add(token)
  }
  return out
}

/** 语义互斥检测：室内/室外、前后左右上下东西南北男女、互斥颜色词绝不误合并。 */
function hasAssetNameConflict(a: string, b: string): boolean {
  const aOut = OUTDOOR_RE.test(a)
  const bOut = OUTDOOR_RE.test(b)
  const aIn = INDOOR_RE.test(a)
  const bIn = INDOOR_RE.test(b)
  if ((aOut && bIn && !aIn && !bOut) || (aIn && bOut && !aOut && !bIn)) return true

  for (const [r1, r2] of DIRECTION_PAIRS) {
    const a1 = r1.test(a)
    const a2 = r2.test(a)
    const b1 = r1.test(b)
    const b2 = r2.test(b)
    if ((a1 && !a2 && b2 && !b1) || (a2 && !a1 && b1 && !b2)) return true
  }

  const cA = extractColors(a)
  const cB = extractColors(b)
  if (cA.size > 0 && cB.size > 0) {
    let overlap = false
    for (const c of cA) {
      if (cB.has(c)) {
        overlap = true
        break
      }
    }
    if (!overlap) return true
  }
  return false
}

function isOrderedSubsequence(short: string, long: string): boolean {
  let i = 0
  for (let j = 0; j < long.length && i < short.length; j++) {
    if (short[i] === long[j]) i++
  }
  return i === short.length
}

function commonSuffixLength(a: string, b: string): number {
  let len = 0
  while (len < a.length && len < b.length && a[a.length - 1 - len] === b[b.length - 1 - len]) {
    len++
  }
  return len
}

function charDiceSimilarity(a: string, b: string): number {
  const setA = new Set(a)
  const setB = new Set(b)
  if (setA.size === 0 || setB.size === 0) return 0
  let inter = 0
  for (const ch of setA) if (setB.has(ch)) inter++
  return (2 * inter) / (setA.size + setB.size)
}

/**
 * 判断两个场景/道具名字是否实质指向同一实体（LLM 重抽时常加减「门头/正门/细框/细边/大」等修饰词）。
 * 返回相似度分数 (0..1]，0 表示不匹配。
 */
export function similarAssetNameScore(rawA: string, rawB: string): number {
  const a = normalizeAssetName(rawA)
  const b = normalizeAssetName(rawB)
  if (!a || !b) return 0
  if (a === b) return 1
  if (isNightSceneName(rawA) !== isNightSceneName(rawB)) return 0
  if (hasAssetNameConflict(a, b)) return 0

  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  const ratio = short.length / long.length

  // 1. 包含或有序子序列（如「山西瑞康门店外」vs「山西瑞康门店门头正门外」、「超市货架前」vs「超市室内货架前」）
  if (short.length >= 3 && long.includes(short) && (ratio >= 0.55 || short.length >= 4)) {
    return 0.75 + ratio * 0.2
  }
  if (short.length >= 3 && isOrderedSubsequence(short, long) && ratio >= 0.55) {
    return 0.7 + ratio * 0.2
  }

  // 2. 同核心名词尾缀(≥2字) + 高字符集重叠（如「透明大圆框眼镜」vs「透明细框圆眼镜」vs「透明细边圆框眼镜」）
  if (short.length >= 4 && commonSuffixLength(a, b) >= 2) {
    const dice = charDiceSimilarity(a, b)
    if (dice >= 0.65) return dice * 0.85
  }

  return 0
}

function isNightAssetRow(row: AssetRow): boolean {
  if (isNightSceneName(row.name)) return true
  return parseAssetFeatures(row.features)['variant'] === 'night'
}

function appendAliasIfNeeded(db: DatabaseSync, row: AssetRow, alias: string): void {
  const trimmed = alias.trim()
  if (!trimmed) return
  if (normalizeAssetName(row.name) === normalizeAssetName(trimmed)) return
  const aliases = parseStringList(row.aliases)
  if (aliases.some((a) => normalizeAssetName(a) === normalizeAssetName(trimmed))) return
  aliases.push(trimmed)
  const nextJson = JSON.stringify(aliases)
  db.prepare('UPDATE asset SET aliases = ? WHERE id = ?').run(nextJson, row.id)
  row.aliases = nextJson
}

function findAsset(
  db: DatabaseSync,
  pid: string,
  kind: string,
  name: string,
  options: { recordAlias?: boolean } = {}
): AssetRow | undefined {
  const rows = db
    .prepare('SELECT id, kind, name, aliases, images, features FROM asset WHERE project_id = ? AND kind = ? ORDER BY rowid')
    .all(pid, kind) as unknown as AssetRow[]
  if (rows.length === 0) return undefined

  const targetNight = kind === 'scene' && isNightSceneName(name)
  const pool = kind === 'scene' ? rows.filter((row) => isNightAssetRow(row) === targetNight) : rows
  if (pool.length === 0) return undefined

  // 已有图的资产优先命中，其次非自动抽取（手动资产）
  const priorityOf = (row: AssetRow): number => {
    if (hasAnyImages(row.images)) return 0
    return parseAssetFeatures(row.features)['source'] === 'extraction' ? 2 : 1
  }
  const sorted = [...pool].sort((a, b) => priorityOf(a) - priorityOf(b) || a.name.length - b.name.length)

  // L1 精确名
  const exact = sorted.find((row) => row.name === name)
  if (exact) return exact

  // L2 写法归一（空格/全半角括号/大小写）
  const key = normalizeAssetName(name)
  if (!key) return undefined
  const normHit = sorted.find((row) => normalizeAssetName(String(row.name)) === key)
  if (normHit) return normHit

  // L3 别名命中
  const aliasHit = sorted.find((row) =>
    parseStringList(row.aliases).some((al) => al === name || normalizeAssetName(al) === key)
  )
  if (aliasHit) return aliasHit

  // L4 场景/道具安全近义变体匹配（有图优先，其次相似度最高）
  if (kind === 'scene' || kind === 'prop') {
    let best: { row: AssetRow; score: number; prio: number } | null = null
    for (const row of sorted) {
      let score = similarAssetNameScore(row.name, name)
      for (const al of parseStringList(row.aliases)) {
        const s = similarAssetNameScore(al, name)
        if (s > score) score = s
      }
      if (score <= 0) continue
      const prio = priorityOf(row)
      if (
        !best ||
        prio < best.prio ||
        (prio === best.prio && score > best.score)
      ) {
        best = { row, score, prio }
      }
    }
    if (best) {
      if (options.recordAlias) appendAliasIfNeeded(db, best.row, name)
      return best.row
    }
  }

  return undefined
}

/**
 * 收集供 LLM 结构化抽取复用的已有场景/道具名：
 * - 排除 `·夜` 自动派生变体；
 * - 已有图的资产排在最前；
 * - 对历史遗留的同义重复名做折叠去噪，避免把脏名字继续喂给模型。
 */
export function collectExistingAssetNamesForPrompt(db: DatabaseSync): { scenes: string[]; props: string[] } {
  const pid = projectId(db)
  if (!pid) return { scenes: [], props: [] }
  const collect = (kind: 'scene' | 'prop'): string[] => {
    const rows = db
      .prepare('SELECT id, kind, name, aliases, images, features FROM asset WHERE project_id = ? AND kind = ? ORDER BY rowid')
      .all(pid, kind) as unknown as AssetRow[]
    const filtered = kind === 'scene' ? rows.filter((row) => !isNightAssetRow(row)) : rows
    filtered.sort((a, b) => {
      const aImg = hasAnyImages(a.images) ? 0 : 1
      const bImg = hasAnyImages(b.images) ? 0 : 1
      if (aImg !== bImg) return aImg - bImg
      const aSrc = parseAssetFeatures(a.features)['source'] === 'extraction' ? 1 : 0
      const bSrc = parseAssetFeatures(b.features)['source'] === 'extraction' ? 1 : 0
      if (aSrc !== bSrc) return aSrc - bSrc
      return a.name.length - b.name.length || a.name.localeCompare(b.name, 'zh-Hans-CN')
    })
    const picked: string[] = []
    for (const row of filtered) {
      const name = String(row.name).trim()
      if (!name) continue
      if (picked.some((existing) => similarAssetNameScore(existing, name) > 0)) continue
      picked.push(name)
    }
    return picked
  }
  return { scenes: collect('scene'), props: collect('prop') }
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

/** 只改给定字段，保留已生成的图片、别名与用户手填的其他 features（用户手改过的 prompt 也不覆盖）。 */
function mergeFeatures(db: DatabaseSync, row: AssetRow, patch: Record<string, unknown>): boolean {
  const current = parseAssetFeatures(row.features)
  let changed = false
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (key === 'prompt' && current['promptEdited'] === true) continue
    if (JSON.stringify(current[key]) === JSON.stringify(value)) continue
    current[key] = value
    changed = true
  }
  if (!changed) return false
  const nextJson = JSON.stringify(current)
  db.prepare('UPDATE asset SET features = ? WHERE id = ?').run(nextJson, row.id)
  row.features = nextJson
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

/** 收集全项目所有集最新 script_doc 中的 extraction（兼容无 episode_id 的旧数据）。 */
function loadLatestExtractions(db: DatabaseSync): ScriptExtraction[] {
  const rows = db
    .prepare('SELECT episode_id, structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid DESC')
    .all() as { episode_id: string | null; structured: string }[]
  const seenEpisodes = new Set<string>()
  const extractions: ScriptExtraction[] = []
  for (const row of rows) {
    const epKey = row.episode_id ?? '__default__'
    if (seenEpisodes.has(epKey)) continue
    seenEpisodes.add(epKey)
    try {
      const parsed = ScriptStructuredSchema.safeParse(JSON.parse(row.structured))
      if (parsed.success && parsed.data.extraction) extractions.push(parsed.data.extraction)
    } catch {
      // 忽略损坏 JSON
    }
  }
  return extractions
}

/** 收集被 segment.cast / segment.ref_override / shot_board.ref_asset_ids 引用的资产 ID。 */
function collectReferencedAssetIds(db: DatabaseSync): Set<string> {
  const ids = new Set<string>()
  try {
    const segRows = db.prepare('SELECT "cast", ref_override FROM segment').all() as {
      cast: string | null
      ref_override: string | null
    }[]
    for (const seg of segRows) {
      for (const id of parseStringList(seg.cast)) ids.add(id)
      if (seg.ref_override) {
        try {
          const parsed = JSON.parse(seg.ref_override) as unknown
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (item && typeof item === 'object' && 'assetId' in item) {
                const aid = String((item as { assetId?: unknown }).assetId ?? '').trim()
                if (aid) ids.add(aid)
              }
            }
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  try {
    const boardRows = db.prepare('SELECT ref_asset_ids FROM shot_board').all() as { ref_asset_ids: string | null }[]
    for (const row of boardRows) {
      for (const id of parseStringList(row.ref_asset_ids)) ids.add(id)
    }
  } catch {
    // shot_board 可能在极旧测试库不存在
  }
  return ids
}

function collectActiveAssetIds(db: DatabaseSync, pid: string, extractions: ScriptExtraction[]): Set<string> {
  const active = new Set<string>()
  for (const ex of extractions) {
    // 角色资产是「资产需求」本身：只要本集抽取里有这个角色（旁白除外），它的资产行就必须在，
    // 不管有没有阶段树——否则重抽时会被 pruneStaleExtractionAssets 当过期占位删掉。
    for (const character of ex.characters) {
      const name = character.name.trim()
      if (!name || name === NARRATOR_NAME) continue
      const row = findAsset(db, pid, 'character', name)
      if (row) active.add(row.id)
    }
    for (const scene of ex.scenes) {
      const name = scene.name.trim()
      if (!name) continue
      const base = findAsset(db, pid, 'scene', name)
      if (!base) continue
      active.add(base.id)
      if (sceneNeedsNight(scene) && !sceneIsNightOnly(scene)) {
        const variant = findAsset(db, pid, 'scene', nightSceneName(base.name)) ?? findAsset(db, pid, 'scene', nightSceneName(name))
        if (variant) active.add(variant.id)
      }
    }
    for (const prop of ex.props ?? []) {
      const name = prop.name.trim()
      if (!name) continue
      const row = findAsset(db, pid, 'prop', name)
      if (row) active.add(row.id)
    }
  }
  return active
}

/**
 * 清理过期无图自动抽取占位资产：
 * 重复点击「结构化抽取」会整体替换本集抽取结果；之前抽取残留的、无图、未手改、未被任何集或分镜引用的
 * `source='extraction'` 占位必须同步清理，否则每次重抽都会多出一批重复待生成资产。
 */
export function pruneStaleExtractionAssets(
  db: DatabaseSync,
  extraActiveIds: Iterable<string> = []
): number {
  const pid = projectId(db)
  if (!pid) return 0
  const extractions = loadLatestExtractions(db)
  if (extractions.length === 0) return 0

  const activeIds = collectActiveAssetIds(db, pid, extractions)
  for (const id of extraActiveIds) activeIds.add(id)
  const referencedIds = collectReferencedAssetIds(db)

  const rows = db
    .prepare('SELECT id, kind, name, aliases, images, features FROM asset WHERE project_id = ?')
    .all(pid) as unknown as AssetRow[]

  // 若某个资产（尤其有图夜变体）的 baseAssetId 指向另一个资产，先保护该基准资产
  const protectedBaseIds = new Set<string>()
  const removable = (row: AssetRow): boolean => {
    if (row.kind !== 'scene' && row.kind !== 'prop' && row.kind !== 'character') return false
    if (activeIds.has(row.id) || referencedIds.has(row.id)) return false
    if (hasAnyImages(row.images)) return false
    const feat = parseAssetFeatures(row.features)
    if (feat['source'] !== 'extraction') return false
    if (feat['promptEdited'] === true) return false
    // 阶段中若已有图也绝不删
    const phases = parsePhases(feat['phases'])
    if (phases.some((p) => Array.isArray((p as unknown as { images?: unknown[] }).images) && ((p as unknown as { images?: unknown[] }).images?.length ?? 0) > 0)) {
      return false
    }
    return true
  }

  for (const row of rows) {
    if (!removable(row)) {
      const baseId = parseAssetFeatures(row.features)['baseAssetId']
      if (typeof baseId === 'string' && baseId) protectedBaseIds.add(baseId)
    }
  }

  const delStmt = db.prepare('DELETE FROM asset WHERE id = ?')
  let pruned = 0
  for (const row of rows) {
    if (!removable(row)) continue
    if (protectedBaseIds.has(row.id)) continue
    delStmt.run(row.id)
    pruned++
  }
  return pruned
}

export function syncExtractionAssets(
  db: DatabaseSync,
  extraction: ScriptExtraction,
  options: { autoLimits?: boolean; pruneStale?: boolean } = {}
): ExtractionAssetSyncResult {
  const autoLimits = options.autoLimits !== false
  const pid = projectId(db)
  if (!pid) return { scenes: 0, props: 0, nightVariants: 0, updated: 0, characters: 0, phases: 0, pruned: 0 }
  let scenes = 0
  let props = 0
  let nightVariants = 0
  let updated = 0
  let characters = 0
  let phasesAdded = 0
  const touchedIds = new Set<string>()

  // 角色：每个非旁白角色都要有资产行（资产需求），不再要求必须带阶段树。
  // 外形提示词写进 features.prompt，让资产页能显示「待生成」；已有图的资产不回写 prompt，
  // 避免覆盖生图时记录的真实提示词。
  for (const character of extraction.characters) {
    const name = character.name.trim()
    // 旁白只给音色，没有外形、不出人设图
    if (!name || name === NARRATOR_NAME) continue
    const incoming = character.phases ?? []
    const appearance = (character.appearance ?? '').trim()
    const base = findAsset(db, pid, 'character', name)
    const existingPhases = base ? parsePhases(parseAssetFeatures(base.features)['phases']) : []
    // 自动抽取套上限（NPC 2 / 其余 9）；手动保存不限制（软限），已有的手动阶段也永不回删
    const cap = autoLimits ? characterPhaseLimit(db, name) : Number.POSITIVE_INFINITY
    const limit = autoLimits ? Math.max(0, cap - existingPhases.length) : Number.POSITIVE_INFINITY
    const merged = mergeExtractionPhases(existingPhases, incoming, limit)
    if (!base) {
      const id = createAsset(db, pid, 'character', name, {
        kind: 'character',
        source: 'extraction',
        ...(appearance ? { appearance, prompt: appearance } : {}),
        phases: merged.phases
      })
      touchedIds.add(id)
      characters++
      phasesAdded += merged.added
      continue
    }
    touchedIds.add(base.id)
    const patch: Record<string, unknown> = { phases: merged.phases }
    if (appearance) {
      patch['appearance'] = appearance
      // 已生成过设定图的角色：prompt 保留生图时的真实提示词，只补外形
      if (!hasAnyImages(base.images)) patch['prompt'] = appearance
    }
    if (mergeFeatures(db, base, patch)) {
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
    let base = findAsset(db, pid, 'scene', name, { recordAlias: true })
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
    touchedIds.add(base.id)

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
      const variantName = nightSceneName(base.name)
      const variant = findAsset(db, pid, 'scene', variantName, { recordAlias: true })
      const nightFeatures = {
        prompt: buildNightScenePrompt(prompt),
        variant: 'night',
        baseAssetId: base.id,
        timeOfDay: ['night'],
        kind: 'scene',
        source: 'extraction'
      }
      if (!variant) {
        const id = createAsset(db, pid, 'scene', variantName, nightFeatures)
        touchedIds.add(id)
        nightVariants++
      } else {
        touchedIds.add(variant.id)
        if (mergeFeatures(db, variant, nightFeatures)) {
          updated++
        }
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
    const existing = findAsset(db, pid, 'prop', name, { recordAlias: true })
    if (!existing) {
      const id = createAsset(db, pid, 'prop', name, features)
      touchedIds.add(id)
      props++
    } else {
      touchedIds.add(existing.id)
      if (mergeFeatures(db, existing, features)) {
        updated++
      }
    }
  }

  const pruned = options.pruneStale ? pruneStaleExtractionAssets(db, touchedIds) : 0
  return { scenes, props, nightVariants, updated, characters, phases: phasesAdded, pruned }
}
