import { useEffect, useState } from 'react'
import { mediaUrl } from './media'

export interface RefItem {
  order: number
  assetId: string
  name: string
  path: string
  exists: boolean
}

const cache = new Map<string, RefItem[]>()

/**
 * 参考图按段懒取：时间线/提示词卡都按当前页请求，避免 156 段一次性 156 次 IPC。
 * 同段结果在内存里缓存，翻回来不重复请求。
 */
export function useSegmentRefs(projectPath: string, nos: number[]): Record<number, RefItem[]> {
  const [map, setMap] = useState<Record<number, RefItem[]>>(() => {
    const out: Record<number, RefItem[]> = {}
    if (!projectPath) return out
    for (const no of nos) {
      const hit = cache.get(`${projectPath}|${no}`)
      if (hit) out[no] = hit
    }
    return out
  })
  const key = nos.join(',')

  useEffect(() => {
    if (!projectPath || nos.length === 0) return
    let alive = true
    const missing = nos.filter((no) => !cache.has(`${projectPath}|${no}`))
    if (missing.length === 0) {
      const out: Record<number, RefItem[]> = {}
      for (const no of nos) {
        const hit = cache.get(`${projectPath}|${no}`)
        if (hit) out[no] = hit
      }
      setMap(out)
      return
    }
    void Promise.all(
      missing.map(async (no) => {
        const r = await window.dc.asset.manifest({ projectPath, segmentNo: no })
        const refs = r.ok ? (r.data.refs as unknown as RefItem[]) : []
        cache.set(`${projectPath}|${no}`, refs)
        return [no, refs] as const
      })
    ).then(() => {
      if (!alive) return
      const out: Record<number, RefItem[]> = {}
      for (const no of nos) {
        const hit = cache.get(`${projectPath}|${no}`)
        if (hit) out[no] = hit
      }
      setMap(out)
    })
    return () => {
      alive = false
    }
    // key 覆盖 nos 内容；projectPath 变化也重取
  }, [projectPath, key])

  return map
}

export function firstExistingRef(refs: RefItem[] | undefined): RefItem | null {
  return refs?.find((r) => r.exists && r.path) ?? null
}

export function refUrl(ref: RefItem): string {
  return mediaUrl(ref.path)
}
