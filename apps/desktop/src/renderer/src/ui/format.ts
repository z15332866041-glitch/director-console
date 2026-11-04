/** 时长、文件大小等展示用的纯函数；不依赖 window，方便单测。 */

export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '—'
  if (seconds < 60) return `${Math.round(seconds)}s`
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return `${m}:${String(s).padStart(2, '0')}`
}

export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`
}

/** 取路径末段，用于卡片上显示文件名而不是整条相对路径。 */
export function baseName(path: string | null | undefined): string {
  if (!path) return '—'
  const parts = path.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] || path
}
