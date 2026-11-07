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
