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

/** segment.ref_override 的一项（手动覆盖列表）。 */
export interface RefOverrideItem {
  assetId: string
  name: string
  path: string
  phaseId?: string
}

export interface SegmentRefState {
  refs: RefItem[]
  /** 非空 = 该段处于手动覆盖模式（按此顺序生效）；空 = 自动 */
  override: RefOverrideItem[]
}

interface CacheEntry {
  state: SegmentRefState
  at: number
}

/** manifest 现在会随提示词/资产变化自动解析，短缓存避免翻页回来看到旧图。 */
const TTL_MS = 15_000
const cache = new Map<string, CacheEntry>()

function cacheKey(projectPath: string, episodeId: string | undefined, profileId: string | undefined, no: number): string {
  return `${projectPath}|${episodeId ?? ''}|${profileId ?? ''}|${no}`
}

function fresh(key: string): SegmentRefState | null {
  const hit = cache.get(key)
  if (!hit) return null
  if (Date.now() - hit.at > TTL_MS) {
    cache.delete(key)
    return null
  }
  return hit.state
}

/** 保存/清除手动覆盖后调用：只清该段缓存，配合 hook 的 revision 触发重取。 */
export function invalidateSegmentRef(
  projectPath: string,
  episodeId: string | undefined,
  profileId: string | undefined,
  no: number
): void {
  cache.delete(cacheKey(projectPath, episodeId, profileId, no))
}

/**
 * 参考图按段懒取：时间线/提示词卡都按当前页请求，避免 156 段一次性 156 次 IPC。
 * 同段结果在内存里短缓存，翻回来不重复请求；资产/提示词变化后 15s 内自动刷新。
 * 多集之后段号只在集内唯一：缓存键与 manifest 都必须带 episodeId，否则会串集取错图。
 * revision 变化（保存了手动参考图）时强制重取当前页。
 */
export function useSegmentRefs(
  projectPath: string,
  nos: number[],
  profileId?: string,
  episodeId?: string,
  revision = 0
): Record<number, SegmentRefState> {
  const [map, setMap] = useState<Record<number, SegmentRefState>>(() => {
    const out: Record<number, SegmentRefState> = {}
    if (!projectPath) return out
    for (const no of nos) {
      const hit = fresh(cacheKey(projectPath, episodeId, profileId, no))
      if (hit) out[no] = hit
    }
    return out
  })
  const key = `${episodeId ?? ''}|${profileId ?? ''}|${revision}|${nos.join(',')}`

  useEffect(() => {
    if (!projectPath || nos.length === 0) return
    let alive = true
    const missing = nos.filter((no) => !fresh(cacheKey(projectPath, episodeId, profileId, no)))
    if (missing.length === 0) {
      const out: Record<number, SegmentRefState> = {}
      for (const no of nos) {
        const hit = fresh(cacheKey(projectPath, episodeId, profileId, no))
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
        const state: SegmentRefState = r.ok
          ? {
              refs: r.data.refs as unknown as RefItem[],
              override: (r.data.refOverride ?? []) as unknown as RefOverrideItem[]
            }
          : { refs: [], override: [] }
        cache.set(cacheKey(projectPath, episodeId, profileId, no), { state, at: Date.now() })
        return [no, state] as const
      })
    ).then(() => {
      if (!alive) return
      const out: Record<number, SegmentRefState> = {}
      for (const no of nos) {
        const hit = fresh(cacheKey(projectPath, episodeId, profileId, no))
        if (hit) out[no] = hit
      }
      setMap(out)
    })
    return () => {
      alive = false
    }
    // key 覆盖 nos 内容、集与 revision；projectPath 变化也重取
  }, [projectPath, key, profileId, episodeId])

  return map
}

export function firstExistingRef(refs: RefItem[] | undefined): RefItem | null {
  return refs?.find((r) => r.exists && r.path) ?? null
}

export function refUrl(ref: RefItem): string {
  return mediaUrl(ref.path)
}
