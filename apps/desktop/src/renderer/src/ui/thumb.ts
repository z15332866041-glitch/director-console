import { useEffect, useRef, useState } from 'react'
import { mediaUrl } from './media'

/**
 * 首帧缩略图：卡片只放 <img>，不挂 <video>。
 * 用离屏 video 取第一帧画到 canvas，再按文件缓存 dataURL；并发上限 3，避免 40 张卡片一起解码。
 */

const MAX_CONCURRENT = 4
const cache = new Map<string, string | null>()
const pending = new Map<string, Promise<string | null>>()

let active = 0
const waiters: (() => void)[] = []

function acquire(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active++
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    waiters.push(() => {
      active++
      resolve()
    })
  })
}

function release(): void {
  active = Math.max(0, active - 1)
  const next = waiters.shift()
  if (next) next()
}

function extractOnce(file: string): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    let settled = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      try {
        video.removeAttribute('src')
        video.load()
      } catch {
        /* 忽略清理失败 */
      }
      resolve(value)
    }
    const timer = window.setTimeout(() => finish(null), 6000)

    video.muted = true
    video.preload = 'auto'
    video.playsInline = true
    // 不 seek：dc-media 不支持 Range，seek 容易卡死；首帧在 loadeddata 时已解码，直接画
    const draw = (): void => {
      try {
        if (!video.videoWidth || !video.videoHeight) return
        const w = 480
        const ratio = video.videoHeight / video.videoWidth
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = Math.max(1, Math.round(w * ratio))
        const ctx = canvas.getContext('2d')
        if (!ctx) return finish(null)
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        finish(canvas.toDataURL('image/jpeg', 0.72))
      } catch {
        finish(null)
      }
    }
    video.onloadeddata = draw
    video.oncanplay = draw
    video.onerror = () => finish(null)
    video.src = mediaUrl(file)
  })
}

export function firstFrame(file: string): Promise<string | null> {
  const hit = cache.get(file)
  if (hit !== undefined) return Promise.resolve(hit)
  const inflight = pending.get(file)
  if (inflight) return inflight
  const p = acquire()
    .then(() => extractOnce(file))
    .then((dataUrl) => {
      cache.set(file, dataUrl)
      return dataUrl
    })
    .finally(() => {
      pending.delete(file)
      release()
    })
  pending.set(file, p)
  return p
}

/** 进入视口才取缩略图（配合 rootMargin 提前一点），不在视口的卡片完全不发请求。 */
export function useFirstFrame(file: string | null): { src: string | null; ref: React.RefObject<HTMLDivElement | null> } {
  const ref = useRef<HTMLDivElement | null>(null)
  const [src, setSrc] = useState<string | null>(() => (file ? (cache.get(file) ?? null) : null))

  useEffect(() => {
    if (!file) return
    const cached = cache.get(file)
    if (cached !== undefined) {
      setSrc(cached)
      return
    }
    setSrc(null)
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      let alive = true
      void firstFrame(file).then((v) => alive && setSrc(v))
      return () => {
        alive = false
      }
    }
    let alive = true
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        io.disconnect()
        void firstFrame(file).then((v) => {
          if (alive) setSrc(v)
        })
      },
      { rootMargin: '240px' }
    )
    io.observe(el)
    return () => {
      alive = false
      io.disconnect()
    }
  }, [file])

  return { src, ref }
}
