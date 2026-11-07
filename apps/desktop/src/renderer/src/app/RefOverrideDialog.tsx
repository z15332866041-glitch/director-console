import { useEffect, useState } from 'react'
import { Button } from '../ui/primitives'
import { Modal, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import type { AssetLike } from './assetsWall'
import {
  buildPickerGroups,
  isSelected,
  moveRef,
  refItemOf,
  removeRef,
  toggleRef
} from './refOverride'
import type { PickerAsset, RefOverrideItem } from './refOverride'

/**
 * 段级「手动参考图」弹窗：从资产库（人物/场景/道具，含阶段）选图，可多选、上下调整顺序、移除。
 * 保存后该段完全使用手动列表；清空请用段卡上的「恢复自动」。
 */
export function RefOverrideDialog({
  open,
  segmentNo,
  assets,
  value,
  maxImages,
  busy,
  onCancel,
  onSave
}: {
  open: boolean
  segmentNo: number
  assets: AssetLike[]
  value: RefOverrideItem[]
  maxImages: number
  busy: boolean
  onCancel: () => void
  onSave: (refs: RefOverrideItem[]) => void
}): React.JSX.Element {
  const [list, setList] = useState<RefOverrideItem[]>(value)
  // 资产名可点：展开/收起该资产的阶段图（默认展开）
  const [closed, setClosed] = useState<Record<string, boolean>>({})

  useEffect(() => {
    if (open) setList(value)
  }, [open, value])

  const groups = buildPickerGroups(assets)

  const pick = (asset: AssetLike, path: string): void => {
    const image = (asset.images ?? []).find((entry) => entry.path === path)
    if (!image) return
    const result = toggleRef(list, refItemOf(asset, image), Math.max(1, maxImages))
    if (result.full) {
      toast.warn(`最多 ${Math.max(1, maxImages)} 张`)
      return
    }
    setList(result.list)
  }

  const tile = (asset: AssetLike, path: string, label: string): React.JSX.Element => {
    const selected = isSelected(list, { path })
    return (
      <button
        key={path}
        type="button"
        className={selected ? 'ref-tile on' : 'ref-tile'}
        aria-pressed={selected}
        data-ref-tile={path}
        title={`${asset.name}${label ? ` · ${label}` : ''}`}
        onClick={() => pick(asset, path)}
      >
        <img src={mediaUrl(path)} alt={asset.name} loading="lazy" />
        {label ? <span className="ref-tile-label">{label}</span> : null}
      </button>
    )
  }

  const assetBlock = (entry: PickerAsset): React.JSX.Element => {
    const collapsed = Boolean(closed[entry.asset.id])
    return (
      <div key={entry.asset.id} className="ref-asset" data-ref-asset={entry.asset.name}>
        <button
          type="button"
          className="ref-asset-name"
          aria-expanded={!collapsed}
          data-ref-asset-toggle={entry.asset.name}
          onClick={() => setClosed((prev) => ({ ...prev, [entry.asset.id]: !collapsed }))}
        >
          {entry.asset.name}
        </button>
        {collapsed ? null : (
          <>
            {entry.phases.map((group) => (
              <div key={group.phase.id} className="ref-phase" style={{ paddingLeft: group.depth * 10 }}>
                <span className="ref-phase-name">{group.phase.name}</span>
                <div className="ref-tiles">
                  {group.images.map((image) => tile(entry.asset, image.path, group.phase.name))}
                </div>
              </div>
            ))}
            {entry.loose.length > 0 ? (
              <div className="ref-phase">
                {entry.phases.length > 0 ? <span className="ref-phase-name">设定图</span> : null}
                <div className="ref-tiles">
                  {entry.loose.map((image) => tile(entry.asset, image.path, ''))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    )
  }

  return (
    <Modal
      open={open}
      title={`第 ${segmentNo} 段 · 手动参考图`}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={busy || list.length === 0}
            data-ref-save
            onClick={() => onSave(list)}
          >
            {busy ? '保存中…' : `保存（${list.length} 张）`}
          </Button>
        </>
      }
    >
      <div className="ref-picker" data-ref-override-dialog={segmentNo}>
        <div className="ref-selected">
          <div className="ref-selected-head">
            <span>已选 {list.length}/{Math.max(1, maxImages)}</span>
          </div>
          {list.length === 0 ? (
            <p className="ref-empty">从下方资产库选图</p>
          ) : (
            <ol className="ref-selected-list">
              {list.map((item, index) => (
                <li key={item.path} className="ref-selected-row" data-ref-row={item.path}>
                  <span className="ref-order">{index + 1}</span>
                  <img src={mediaUrl(item.path)} alt={item.name} loading="lazy" />
                  <span className="ref-selected-name">{item.name}</span>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-ref-up
                    title="上移"
                    disabled={index === 0}
                    onClick={() => setList(moveRef(list, item.path, -1))}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-ref-down
                    title="下移"
                    disabled={index === list.length - 1}
                    onClick={() => setList(moveRef(list, item.path, 1))}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    data-ref-remove
                    title="移除"
                    onClick={() => setList(removeRef(list, item.path))}
                  >
                    移除
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="ref-library">
          {groups.length === 0 ? (
            <p className="ref-empty">资产库还没有图片</p>
          ) : (
            groups.map((group) => (
              <section key={group.kind} className="ref-group" data-ref-group={group.kind}>
                <h4>{group.label}</h4>
                {group.assets.map(assetBlock)}
              </section>
            ))
          )}
        </div>
      </div>
    </Modal>
  )
}
