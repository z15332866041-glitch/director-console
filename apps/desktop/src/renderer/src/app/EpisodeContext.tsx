import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { Episode } from '@dc/contracts'
import { pickEpisodeId, readRememberedEpisodeId, rememberEpisodeId, shouldRememberEpisode } from './episodeStore'

export interface EpisodeScope {
  /** 当前项目路径；空字符串表示还没打开项目 */
  projectPath: string
  episodes: Episode[]
  currentEpisode: Episode | null
  currentEpisodeId: string | null
  loading: boolean
  error: string | null
  setEpisode: (episodeId: string) => void
  /** 重新拉集列表（新建/重命名/删除/排序、导入确认后调用），返回最新列表 */
  refresh: () => Promise<Episode[]>
}

const FALLBACK: EpisodeScope = {
  projectPath: '',
  episodes: [],
  currentEpisode: null,
  currentEpisodeId: null,
  loading: false,
  error: null,
  setEpisode: () => undefined,
  refresh: async () => []
}

const EpisodeContext = createContext<EpisodeScope | null>(null)

function byNo(list: Episode[]): Episode[] {
  return [...list].sort((a, b) => a.no - b.no)
}

/**
 * 全局当前集：按项目记忆（dc-episode:<projectPath>），切换项目恢复该项目的集，
 * 记忆失效（集被删）时落回第 1 集。页面只读 currentEpisodeId，切换即重新加载。
 */
export function EpisodeProvider({
  projectPath,
  children
}: {
  projectPath: string
  children: ReactNode
}): React.JSX.Element {
  const [episodes, setEpisodes] = useState<Episode[]>([])
  const [episodesPath, setEpisodesPath] = useState('')
  const [currentEpisodeId, setCurrentEpisodeId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const apply = useCallback((list: Episode[], path: string) => {
    setEpisodes(list)
    setEpisodesPath(path)
    setCurrentEpisodeId((cur) => {
      // 切项目时 cur 属于上一个项目，不能在列表里就忽略它
      const inList = cur && list.some((e) => e.id === cur) ? cur : null
      return pickEpisodeId(list, inList ?? readRememberedEpisodeId(path))
    })
  }, [])

  const load = useCallback(
    async (path: string): Promise<Episode[]> => {
      if (!path) return []
      const r = await window.dc.episode.list({ projectPath: path })
      if (!r.ok) {
        setError(`${r.error.code}: ${r.error.message}`)
        setEpisodes([])
        setEpisodesPath('')
        setCurrentEpisodeId(null)
        return []
      }
      const list = byNo(r.data)
      setError(null)
      apply(list, path)
      return list
    },
    [apply]
  )

  useEffect(() => {
    if (!projectPath) {
      setEpisodes([])
      setEpisodesPath('')
      setCurrentEpisodeId(null)
      setError(null)
      setLoading(false)
      return
    }
    let alive = true
    // 项目切换先清空：避免旧项目的集在新项目路径下被短暂展示/误操作
    setEpisodes([])
    setEpisodesPath('')
    setCurrentEpisodeId(null)
    setLoading(true)
    void window.dc.episode
      .list({ projectPath })
      .then((r) => {
        if (!alive) return
        setLoading(false)
        if (!r.ok) {
          setError(`${r.error.code}: ${r.error.message}`)
          setEpisodes([])
          setEpisodesPath('')
          setCurrentEpisodeId(null)
          return
        }
        setError(null)
        apply(byNo(r.data), projectPath)
      })
      .catch((e: unknown) => {
        if (!alive) return
        setLoading(false)
        setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      alive = false
    }
  }, [projectPath, apply])

  // 选中的集落盘：下次打开同一项目直接回到这一集。
  // 必须确认 episodes 就是当前项目的列表：切项目的那一次渲染里 state 还是上一个项目的
  // 集列表，直接写会把新项目的记忆覆盖成旧项目的集 id。
  useEffect(() => {
    if (currentEpisodeId && shouldRememberEpisode({ projectPath, episodesPath, currentEpisodeId, episodes })) {
      rememberEpisodeId(projectPath, currentEpisodeId)
    }
  }, [projectPath, episodesPath, currentEpisodeId, episodes])

  const setEpisode = useCallback(
    (episodeId: string) => {
      setCurrentEpisodeId(episodeId)
      if (projectPath) rememberEpisodeId(projectPath, episodeId)
    },
    [projectPath]
  )

  const refresh = useCallback(async (): Promise<Episode[]> => load(projectPath), [load, projectPath])

  const value = useMemo<EpisodeScope>(
    () => ({
      projectPath,
      episodes,
      currentEpisode: episodes.find((e) => e.id === currentEpisodeId) ?? null,
      currentEpisodeId,
      loading,
      error,
      setEpisode,
      refresh
    }),
    [projectPath, episodes, currentEpisodeId, loading, error, setEpisode, refresh]
  )

  return <EpisodeContext.Provider value={value}>{children}</EpisodeContext.Provider>
}

/** 页面读取当前集；没有 Provider（测试/独立渲染）时退回空作用域，IPC 仍按后端默认集工作。 */
export function useEpisode(): EpisodeScope {
  return useContext(EpisodeContext) ?? FALLBACK
}
