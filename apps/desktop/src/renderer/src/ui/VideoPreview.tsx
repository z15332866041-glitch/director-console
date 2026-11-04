import { useState } from 'react'
import { baseName, formatDuration } from './format'
import { mediaUrl } from './media'

/**
 * 成片预览：首帧即缩略图（video preload=metadata），角标显示时长，
 * 文件缺失/读不到时给明确文案而不是一个黑框。
 */
export function VideoPreview({
  file,
  emptyText = '还没有成片',
  className
}: {
  file: string | null
  emptyText?: string
  className?: string
}): React.JSX.Element {
  const [durationSec, setDurationSec] = useState<number | null>(null)
  const [broken, setBroken] = useState(false)

  if (!file) return <span className="muted">{emptyText}</span>
  if (broken) {
    return (
      <span className="issue-warn">
        成片文件读不到（可能已被移动或删除）：{baseName(file)}
      </span>
    )
  }

  return (
    <div className={['video-thumb', className ?? ''].join(' ').trim()}>
      <video
        src={mediaUrl(file)}
        controls
        preload="metadata"
        onLoadedMetadata={(e) => setDurationSec(e.currentTarget.duration)}
        onError={() => setBroken(true)}
      />
      <div className="video-thumb-meta">
        <span className="video-duration" title="成片时长">
          {formatDuration(durationSec)}
        </span>
        <span className="muted ellipsis" title={file}>
          {baseName(file)}
        </span>
      </div>
    </div>
  )
}
