/**
 * 角色/场景阶段树纯函数：排序、上限、触发词匹配、阶段生图提示词。
 * 不依赖数据库与 zod，主进程与单测共用。
 */

export interface PhaseLike {
  id: string
  name: string
  order: number
  parentId?: string
  prompt?: string
  trigger?: string
}

function byOrder(a: PhaseLike, b: PhaseLike): number {
  return a.order - b.order || a.name.localeCompare(b.name, 'zh-Hans-CN')
}

/** id → 阶段；重复 id 保留第一个。 */
export function phaseIndex(phases: PhaseLike[]): Map<string, PhaseLike> {
  const map = new Map<string, PhaseLike>()
  for (const phase of phases) {
    if (!map.has(phase.id)) map.set(phase.id, phase)
  }
  return map
}

/**
 * 根阶段：parentId 为空，或父节点已不存在（坏数据按根处理，避免整棵树不可用）。
 */
export function rootPhases<T extends PhaseLike>(phases: T[]): T[] {
  const index = phaseIndex(phases)
  return phases.filter((phase) => !phase.parentId || !index.has(phase.parentId)).sort(byOrder)
}

/** 直接子阶段，按 order 排序。 */
export function childPhases<T extends PhaseLike>(phases: T[], parentId: string): T[] {
  return phases.filter((phase) => phase.parentId === parentId).sort(byOrder)
}

/** 层级深度：根=0；按父链累计，遇到环/断链就停在当前深度。 */
export function phaseDepth(phases: PhaseLike[], phase: PhaseLike): number {
  const index = phaseIndex(phases)
  const seen = new Set<string>([phase.id])
  let depth = 0
  let current = phase
  while (current.parentId) {
    const parent = index.get(current.parentId)
    if (!parent || seen.has(parent.id)) break
    seen.add(parent.id)
    depth++
    current = parent
  }
  return depth
}

/** 从父到子的深度优先顺序；父阶段一定排在子阶段之前，环/孤儿兜底排在最后。 */
export function phaseTreeOrder(phases: PhaseLike[]): PhaseLike[] {
  const visited = new Set<string>()
  const out: PhaseLike[] = []
  const walk = (nodes: PhaseLike[]): void => {
    for (const node of nodes) {
      if (visited.has(node.id)) continue
      visited.add(node.id)
      out.push(node)
      walk(childPhases(phases, node.id))
    }
  }
  walk(rootPhases(phases))
  // 环或异常分支：按 order 兜底补上，保证每个阶段都能被看到
  for (const phase of phases.slice().sort(byOrder)) {
    if (visited.has(phase.id)) continue
    visited.add(phase.id)
    out.push(phase)
  }
  return out
}

/** 某阶段的所有祖先（由近到远）。 */
export function phaseAncestors(phases: PhaseLike[], phaseId: string): PhaseLike[] {
  const index = phaseIndex(phases)
  const start = index.get(phaseId)
  if (!start) return []
  const seen = new Set<string>([start.id])
  const out: PhaseLike[] = []
  let current = start
  while (current.parentId) {
    const parent = index.get(current.parentId)
    if (!parent || seen.has(parent.id)) break
    seen.add(parent.id)
    out.push(parent)
    current = parent
  }
  return out
}

export interface ScriptPhaseLike {
  name: string
  parentName?: string
}

/**
 * 自动抽取上限（软限，只截断本次新抽取的阶段）：
 * 按树序取前 max 个，父阶段被截掉时子阶段一并丢弃，保证树不悬空。
 */
export function capPhases<T extends PhaseLike>(phases: T[], max: number): T[] {
  if (max <= 0) return []
  const ordered = phaseTreeOrder(phases) as T[]
  const kept: T[] = []
  const keptIds = new Set<string>()
  for (const phase of ordered) {
    if (phase.parentId && !keptIds.has(phase.parentId)) continue
    if (kept.length >= max) break
    kept.push(phase)
    keptIds.add(phase.id)
  }
  return kept
}

/** 抽取阶段的 parentName 版本上限：同名阶段只保留第一个。 */
export function capScriptPhases<T extends ScriptPhaseLike>(phases: T[], max: number): T[] {
  if (phases.length <= 0 || max <= 0) return []
  const nodes: (PhaseLike & { source: T })[] = []
  const byName = new Map<string, (PhaseLike & { source: T })>()
  phases.forEach((phase, index) => {
    const name = phase.name.trim()
    if (!name || byName.has(name)) return
    const parentName = (phase.parentName ?? '').trim()
    const node = {
      id: name,
      name,
      order: index,
      ...(parentName && parentName !== name ? { parentId: parentName } : {}),
      source: phase
    }
    nodes.push(node)
    byName.set(name, node)
  })
  return capPhases(nodes, max).map((node) => node.source)
}

/** trigger 拆成可命中关键词：整句 + 顿号/逗号/分号分隔的短语（太短的不算；整条只有一个短词时保底用它）。 */
export function phaseTriggerKeywords(trigger: string): string[] {
  const text = trigger.trim()
  if (!text) return []
  const out = new Set<string>()
  if (text.length >= 2) out.add(text)
  for (const part of text.split(/[、，,；;/／|｜\n\r\t]+/)) {
    const keyword = part.trim()
    if (keyword.length >= 2) out.add(keyword)
  }
  if (out.size === 0) out.add(text)
  return [...out]
}

/**
 * 在段文本里命中阶段 trigger：优先更深的阶段（越具体越靠后），同深度取 order 大的。
 * 没有命中返回 null。
 */
export function matchPhaseByTrigger<T extends PhaseLike>(phases: T[], text: string): T | null {
  const haystack = text.trim().toLowerCase()
  if (!haystack) return null
  let best: { phase: T; depth: number } | null = null
  for (const phase of phases) {
    const keywords = phaseTriggerKeywords(phase.trigger ?? '')
    if (keywords.length === 0) continue
    if (!keywords.some((keyword) => haystack.includes(keyword.toLowerCase()))) continue
    const depth = phaseDepth(phases, phase)
    if (!best || depth > best.depth || (depth === best.depth && phase.order > best.phase.order)) {
      best = { phase, depth }
    }
  }
  return best?.phase ?? null
}

export interface PhasePromptInput {
  kind: 'character' | 'scene'
  phase: { name: string; prompt: string }
  /** 有父阶段 = 子阶段 img2img；根阶段为空 = 文生图 */
  parent?: { name: string } | null
  /** 全剧风格提示词 */
  style?: string | null
  /** 故事设定提示词（年代/国家/地域/族裔） */
  setting?: string | null
}

/**
 * 阶段图提示词：
 * - 根阶段：阶段 prompt + 全剧风格 + 故事设定；
 * - 子阶段：强制「保持父阶段的长相/服装结构（场景为构图/陈设），仅改…」+ 风格 + 设定。
 */
export function buildPhaseImagePrompt(input: PhasePromptInput): string {
  const phasePrompt = input.phase.prompt.trim()
  const lines: string[] = []
  if (input.parent) {
    lines.push(
      input.kind === 'character'
        ? `以参考图为基准，保持父阶段「${input.parent.name}」的长相、脸型、发型、体型与服装结构完全一致，仅改：${phasePrompt}；画面其他部分保持不变。`
        : `以参考图为基准，保持父阶段「${input.parent.name}」的构图、机位、建筑与陈设位置完全一致，仅改：${phasePrompt}；画面其他部分保持不变。`
    )
  } else if (phasePrompt) {
    lines.push(phasePrompt)
  }
  const style = (input.style ?? '').trim()
  if (style) lines.push(style)
  const setting = (input.setting ?? '').trim()
  if (setting) lines.push(setting)
  return lines.join('\n')
}
