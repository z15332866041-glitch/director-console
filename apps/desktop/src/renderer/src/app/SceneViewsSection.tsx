import { useState } from 'react'
import type { AssetLike } from './assetsWall'
import { Button } from '../ui/primitives'
import { confirmDialog, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import { useEpisode } from './EpisodeContext'

const ROLE_LABEL: Record<string, string> = {
  main: '主视图',
  reverse: '对向',
  top: '俯视',
  oblique: '45°'
}

/**
 * 场景四视图（备用）：默认只用一张主图；需要锁空间关系时手动生成一套。
 * 主图复用现有场景图，另外三张以主图为参考图生图，只改机位。
 */
export function SceneViewsSection({
  projectPath,
  name,
  asset,
  onChanged
}: {
  projectPath: string
  name: string
  asset: AssetLike
  onChanged: () => void
}): React.JSX.Element {
  const [busy, setBusy] = useState(false)
  const episodeId = useEpisode().currentEpisodeId ?? undefined
  const views = (asset.features?.sceneViews ?? {}) as Record<string, string>
  const order = ['main', 'reverse', 'top', 'oblique'].filter((role) => views[role])

  const generate = async (): Promise<void> => {
    const ok = await confirmDialog(
      '生成场景四视图（备用）',
      `将为「${name}」生成一套四视图：主视图复用现有场景图，另生成对向、俯视、45° 三张（消耗 3 次生图）。默认取图仍用主视图，只有手动选图时才会用到其它三张。确定生成？`
    )
    if (!ok) return
    setBusy(true)
    const r = await window.dc.asset.generateSceneViews({
      projectPath,
      name,
      ...(episodeId ? { episodeId } : {})
    })
    setBusy(false)
    if (r.ok) {
      if (r.data.warnings.length) toast.warn(r.data.warnings[0]!)
      else toast.ok('四视图已生成')
      onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  return (
    <div className="scene-views">
      <div className="section-title">场景四视图（备用）</div>
      {order.length > 0 ? (
        <div className="scene-view-grid">
          {order.map((role) => (
            <figure key={role}>
              <img src={mediaUrl(views[role]!)} alt={`${name} ${ROLE_LABEL[role] ?? role}`} />
              <figcaption>{ROLE_LABEL[role] ?? role}</figcaption>
            </figure>
          ))}
        </div>
      ) : (
        <p className="inline-note">默认只用一张场景图；需要锁死空间关系时再生成四视图。</p>
      )}
      <Button type="button" variant="ghost" onClick={() => void generate()} disabled={busy}>
        {busy ? '生成中…' : order.length ? '重新生成四视图' : '生成四视图（备用）'}
      </Button>
    </div>
  )
}
