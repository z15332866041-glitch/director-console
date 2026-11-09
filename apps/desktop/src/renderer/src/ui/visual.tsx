import { useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { mediaUrl } from './media'
import { useFirstFrame } from './thumb'
import './visual.css'

/** 顶部统计卡：段数 / 角色数 / 台词条数 等。 */
export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }): React.JSX.Element {
  return (
    <div className="vis-stat">
      <b>{value}</b>
      <span>{label}</span>
      {hint ? <i title={hint}>{hint}</i> : null}
    </div>
  )
}

export function trackStyle(leftPct: number, widthPct: number): CSSProperties {
  return { '--vis-l': leftPct, '--vis-w': widthPct } as CSSProperties
}

/**
 * 镜头/参考图缩略图：优先走「视频首帧」，其次参考图；都没有时显示景别文字占位，
 * 保证时间线里不会出现空白大块。图片加载失败也退回占位。
 */
export function Frame({
  file,
  src,
  alt,
  placeholder,
  onExpand
}: {
  file?: string | null
  src?: string | null
  alt?: string
  placeholder: string
  /** 点缩略图放大预览；不传则不可点 */
  onExpand?: (url: string, alt: string) => void
}): React.JSX.Element {
  const { src: shot, ref } = useFirstFrame(file ?? null)
  const [broken, setBroken] = useState(false)
  const url = shot ?? (src ? mediaUrl(src) : null)

  return (
    <div className="vis-thumb" ref={ref}>
      {url && !broken ? (
        onExpand ? (
          <button
            type="button"
            className="vis-thumb-open"
            title="点击放大"
            onClick={(e) => {
              e.stopPropagation()
              onExpand(url, alt ?? placeholder)
            }}
          >
            <img src={url} alt={alt ?? placeholder} loading="lazy" onError={() => setBroken(true)} />
          </button>
        ) : (
          <img src={url} alt={alt ?? placeholder} loading="lazy" onError={() => setBroken(true)} />
        )
      ) : (
        <span className="ph" title={placeholder}>
          {placeholder}
        </span>
      )}
    </div>
  )
}

/** 9 格参考图；空位保留虚线格，避免无图时出现空白大块。 */
export function RefGrid({
  refs,
  limit = 9
}: {
  refs: { path: string; name: string; exists: boolean; source?: string }[]
  limit?: number
}): React.JSX.Element {
  const cells = Array.from({ length: limit }, (_, i) => refs[i] ?? null)
  return (
    <div className="vis-refs">
      {cells.map((r, i) =>
        r && r.exists && r.path ? (
          <RefCell key={`${r.path}-${i}`} path={r.path} name={r.name} source={r.source} />
        ) : (
          <span key={`empty-${i}`} className="vis-ref none" aria-hidden="true" />
        )
      )}
    </div>
  )
}

function RefCell({ path, name, source }: { path: string; name: string; source?: string }): React.JSX.Element {
  const [broken, setBroken] = useState(false)
  if (broken) {
    return (
      <span className="vis-ref none" title={`${name}（图片加载失败）`}>
        失败
      </span>
    )
  }
  return (
    <span className="vis-ref has" title={source ? `${name} · ${source}` : name}>
      <img src={mediaUrl(path)} alt={name} loading="lazy" onError={() => setBroken(true)} />
      {source ? <span className="vis-ref-tag">{source}</span> : null}
    </span>
  )
}
