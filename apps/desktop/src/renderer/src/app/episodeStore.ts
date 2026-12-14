import type { Episode } from '@dc/contracts'

/** 每项目记住上次所在集：dc-episode:<projectPath> */
export const EPISODE_STORAGE_PREFIX = 'dc-episode:'

export function episodeStorageKey(projectPath: string): string {
  return `${EPISODE_STORAGE_PREFIX}${projectPath}`
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function readRememberedEpisodeId(projectPath: string): string | null {
  if (!projectPath) return null
  try {
    const value = storage()?.getItem(episodeStorageKey(projectPath))
    return value && value.length > 0 ? value : null
  } catch {
    return null
  }
}

export function rememberEpisodeId(projectPath: string, episodeId: string): void {
  if (!projectPath || !episodeId) return
  try {
    storage()?.setItem(episodeStorageKey(projectPath), episodeId)
  } catch {
    /* 隐私模式/配额满：记不住就退回默认第 1 集，不影响使用 */
  }
}

/** 记住的集还在就恢复它，否则落回第 1 集（列表按集号排序后的第一项）。 */
export function pickEpisodeId(episodes: Episode[], remembered: string | null): string | null {
  if (episodes.length === 0) return null
  if (remembered) {
    const hit = episodes.find((e) => e.id === remembered)
    if (hit) return hit.id
  }
  return [...episodes].sort((a, b) => a.no - b.no)[0]?.id ?? null
}

export function episodeNoLabel(no: number): string {
  return String(no).padStart(2, '0')
}

/** 集切换器主标签：第 03 集 / 共 60 集 */
export function episodeSwitchLabel(current: Episode | null, total: number): string {
  if (!current) return ''
  return `第 ${episodeNoLabel(current.no)} 集 / 共 ${total} 集`
}

/** 排序：把 index 处的集上/下移一格；越界返回 null（不动）。 */
export function moveEpisodeIds(ids: string[], index: number, delta: -1 | 1): string[] | null {
  const target = index + delta
  if (index < 0 || index >= ids.length || target < 0 || target >= ids.length) return null
  const next = ids.slice()
  const [item] = next.splice(index, 1)
  if (!item) return null
  next.splice(target, 0, item)
  return next
}

/** 新建集的默认标题按当前最大集号 +1。 */
export function nextEpisodeNo(episodes: Episode[]): number {
  return episodes.reduce((max, e) => Math.max(max, e.no), 0) + 1
}

/**
 * 是否可以把当前集写进项目记忆。
 * 切项目的那次渲染里 episodes 还是上一个项目的列表、currentEpisodeId 也还是旧 id，
 * 这时写 localStorage 会把新项目的记忆覆盖成旧项目的集，必须等列表落到当前项目才写。
 */
export function shouldRememberEpisode(input: {
  projectPath: string
  episodesPath: string
  currentEpisodeId: string | null
  episodes: Episode[]
}): boolean {
  const { projectPath, episodesPath, currentEpisodeId, episodes } = input
  if (!projectPath || !currentEpisodeId) return false
  if (episodesPath !== projectPath) return false
  return episodes.some((e) => e.id === currentEpisodeId)
}

export interface ImportRowDraft {
  no: number
  title: string
  chars: number
  text: string
  /** AI 智能分集时附带的一句话冲突梗概（可选，仅弹窗预览展示） */
  summary?: string
  /** AI 智能分集时附带的集尾钩子（可选，仅弹窗预览展示） */
  hook?: string
}

/** 确认导入前把可编辑标题收敛成落库参数：空标题按集号兜底，空正文的行不能提交。 */
export function toEpisodeImportPayload(rows: ImportRowDraft[]): { no: number; title: string; text: string }[] {
  return rows
    .filter((row) => row.text.trim().length > 0)
    .map((row) => ({ no: row.no, title: row.title.trim() || `第 ${row.no} 集`, text: row.text }))
}

/** 删预览里的一行；集中间删掉后集号保持原样（后端按集号幂等写入）。 */
export function removeImportRow(rows: ImportRowDraft[], no: number): ImportRowDraft[] {
  return rows.filter((row) => row.no !== no)
}

/** 改预览里某集标题。 */
export function patchImportRowTitle(rows: ImportRowDraft[], no: number, title: string): ImportRowDraft[] {
  return rows.map((row) => (row.no === no ? { ...row, title } : row))
}

/**
 * 把选中的若干集合并成一集：
 * - 集号取选中集里的第一个（选中行按预览顺序，不按勾选顺序）；
 * - 标题沿用第一集标题（弹窗里仍可改）；
 * - 正文按预览顺序用空行拼接，字数按拼接后的正文重算，不截断。
 * 少于 2 集时原样返回（合并按钮在 UI 上也会禁用）。
 */
export function mergeImportRows(rows: ImportRowDraft[], nos: number[]): ImportRowDraft[] {
  const selected = new Set(nos)
  if (selected.size < 2) return rows
  const targets = rows.filter((row) => selected.has(row.no))
  if (targets.length < 2) return rows
  const first = targets[0]!
  const text = targets
    .map((row) => row.text.trim())
    .filter((part) => part.length > 0)
    .join('\n\n')
  if (!text) return rows
  const merged: ImportRowDraft = { no: first.no, title: first.title, chars: text.length, text }
  const out: ImportRowDraft[] = []
  let inserted = false
  for (const row of rows) {
    if (!selected.has(row.no)) {
      out.push(row)
      continue
    }
    if (!inserted) {
      out.push(merged)
      inserted = true
    }
  }
  return out
}

/** 同一批里重复的集号：正常合并不产生重复，用于防御异常输入（确认前拦住）。 */
export function importRowConflicts(rows: ImportRowDraft[]): number[] {
  const seen = new Set<number>()
  const duplicates = new Set<number>()
  for (const row of rows) {
    if (seen.has(row.no)) duplicates.add(row.no)
    seen.add(row.no)
  }
  return [...duplicates].sort((a, b) => a - b)
}
