import { useEffect, useState } from 'react'
import { mediaUrl } from './media'

export interface RefItem {
  order: number
  assetId: string
  name: string
  path: string
  exists: boolean
  /** 手动 / 角色:xxx / 场景:xxx / 道具:xxx */
  source?: string
  /** true = 手绑；false/缺省 = 自动解析补位 */
  manual?: boolean
}

interface CacheEntry {
  refs: RefItem[]
  at: number
}

/** manifest 现在会随提示词/资产变化自动解析，短缓存避免翻页回来看到旧图。 */
const TTL_MS = 15_000
const cache = new Map<string, CacheEntry>()

function fresh(key: string): RefItem[] | null {
  const hit = cache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(key)
    return null
  }
  return hit.refs
}

/**
 * 参考图按段懒取：时间线/提示词卡都按当前页请求，避免 156 段一次性 156 次 IPC。
 * 同段结果在内存里短缓存，翻回来不重复请求；资产/提示词变化后 15s 内自动刷新。
 * 多集之后段号只在集内唯一：缓存键与 manifest 都必须带 episodeId，否则会串集取错图。
 */
export function useSegmentRefs(
  projectPath: string,
  nos: number[],
  profileId?: string,
  episodeId?: string
): Record<number, RefItem[]> {
  const cacheKey = (no: number): string => `${projectPath}|${episodeId ?? ''}|${profileId ?? ''}|${no}`
  const [map, setMap] = useState<Record<number, RefItem[]>>(() => {
    const out: Record<number, RefItem[]> = {}
    if (!projectPath) return out
    for (const no of nos) {
      const hit = fresh(cacheKey(no))
      if (hit) out[no] = hit
    }
    return out
  })
  const key = `${episodeId ?? ''}|${profileId ?? ''}|${nos.join(',')}`

  useEffect(() => {
    if (!projectPath || nos.length === 0) return
    let alive = true
    const missing = nos.filter((no) => !fresh(cacheKey(no)))
    if (missing.length === 0) {
      const out: Record<number, RefItem[]> = {}
      for (const no of nos) {
        const hit = fresh(cacheKey(no))
        if (hit) out[no] = hit
      }
      setMap(out)
      return
    }
    void Promise.all(
      missing.map(async (no) => {
        const r = await window.dc.asset.manifest({
          projectPath,
          segmentNo: no,
          ...(profileId ? { profileId } : {}),
          ...(episodeId ? { episodeId } : {})
        })
        const refs = r.ok ? (r.data.refs as unknown as RefItem[]) : []
        cache.set(cacheKey(no), { refs, at: Date.now() })
        return [no, refs] as const
      })
    ).then(() => {
      if (!alive) return
      const out: Record<number, RefItem[]> = {}
      for (const no of nos) {
        const hit = fresh(cacheKey(no))
        if (hit) out[no] = hit
      }
      setMap(out)
    })
    return () => {
      alive = false
    }
    // key 覆盖 nos 内容与集；projectPath 变化也重取
  }, [projectPath, key, profileId, episodeId])

  return map
}

export function firstExistingRef(refs: RefItem[] | undefined): RefItem | null {
  return refs?.find((r) => r.exists && r.path) ?? null
}

export function refUrl(ref: RefItem): string {
  return mediaUrl(ref.path)
}
