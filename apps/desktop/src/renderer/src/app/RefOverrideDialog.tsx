import { useEffect, useMemo, useState } from 'react'
import { Button } from '../ui/primitives'
import { Modal, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import type { AssetLike } from './assetsWall'
import {
  OVERRIDE_KIND_LABEL,
  buildPickerGroups,
  isSelected,
  refItemOf,
  removeRef,
  reorderRef,
  toggleRef
} from './refOverride'
import type { OverrideKind, RefOverrideItem } from './refOverride'

/**
 * 段级「手动参考图」弹窗：自动解析结果永远保留，这里选的是「补充图」。
 * 布局：顶部横向已选 chip（拖动排序、× 移除）→ 左侧 人物/场景/道具 竖排分类 → 右侧紧凑缩略图网格。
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
  const [cat, setCat] = useState<OverrideKind>('character')
  const [dragFrom, setDragFrom] = useState<number | null>(null)

  useEffect(() => {
    if (open) {
      setList(value)
      setDragFrom(null)
    }
  }, [open, value])

  const groups = useMemo(() => buildPickerGroups(assets), [assets])
  const active = groups.find((group) => group.kind === cat) ?? groups[0] ?? null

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

  const tiles = active
    ? active.assets.flatMap((entry) => {
        const rows = entry.phases.flatMap((phase) =>
          phase.images.map((image) => ({ path: image.path, phase: phase.phase.name }))
        )
        for (const image of entry.loose) rows.push({ path: image.path, phase: '' })
        return rows.map((row) => ({ asset: entry.asset, ...row }))
      })
    : []

  return (
    <Modal
      open={open}
      wide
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
            {busy ? '保存中…' : `保存补充（${list.length} 张）`}
          </Button>
        </>
      }
    >
      <div className="ref-picker" data-ref-override-dialog={segmentNo}>
        <div className="ref-selected">
          <div className="ref-selected-head">
            <span>已选补充 {list.length}/{Math.max(1, maxImages)}</span>
            <span className="muted small">自动结果始终保留；这里只追加，拖动 chip 可排序</span>
          </div>
          {list.length === 0 ? (
            <p className="ref-empty">还没有补充图：从右侧资产库点选，自动参考图不受影响</p>
          ) : (
            <div className="ref-chips" role="list">
              {list.map((item, index) => (
                <div
                  key={item.path}
                  className={dragFrom === index ? 'ref-chip dragging' : 'ref-chip'}
                  role="listitem"
                  draggable={!busy}
                  data-ref-row={item.path}
                  onDragStart={() => setDragFrom(index)}
                  onDragOver={(event) => {
                    if (dragFrom === null) return
                    event.preventDefault()
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    if (dragFrom !== null) setList(reorderRef(list, dragFrom, index))
                    setDragFrom(null)
                  }}
                  onDragEnd={() => setDragFrom(null)}
                >
                  <span className="ref-chip-order">{index + 1}</span>
                  <img src={mediaUrl(item.path)} alt={item.name} loading="lazy" />
                  <span className="ref-chip-name" title={item.name}>
                    {item.name}
                  </span>
                  <button
                    type="button"
                    className="ref-chip-x"
                    data-ref-remove
                    title={`移除 ${item.name}`}
                    aria-label={`移除 ${item.name}`}
                    disabled={busy}
                    onClick={() => setList(removeRef(list, item.path))}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="ref-body">
          <nav className="ref-cats" role="tablist" aria-label="参考图分类">
            {(['character', 'scene', 'prop'] as OverrideKind[]).map((kind) => {
              const group = groups.find((item) => item.kind === kind)
              const count = group ? group.assets.reduce((sum, entry) => sum + entry.phases.reduce((n, phase) => n + phase.images.length, 0) + entry.loose.length, 0) : 0
              return (
                <button
                  key={kind}
                  type="button"
                  role="tab"
                  className={active?.kind === kind ? 'ref-cat on' : 'ref-cat'}
                  aria-selected={active?.kind === kind}
                  data-ref-cat={kind}
                  disabled={!group}
                  onClick={() => setCat(kind)}
                >
                  <span>{OVERRIDE_KIND_LABEL[kind]}</span>
                  <b>{count}</b>
                </button>
              )
            })}
          </nav>

          <div className="ref-library">
            {!active ? (
              <p className="ref-empty">资产库还没有图片；先到资产页生成人物 / 场景 / 道具图</p>
            ) : tiles.length === 0 ? (
              <p className="ref-empty">「{active.label}」还没有图片</p>
            ) : (
              <div className="ref-grid" data-ref-group={active.kind}>
                {tiles.map((row) => {
                  const selected = isSelected(list, { path: row.path })
                  return (
                    <button
                      key={row.path}
                      type="button"
                      className={selected ? 'ref-tile on' : 'ref-tile'}
                      aria-pressed={selected}
                      data-ref-tile={row.path}
                      title={`${row.asset.name}${row.phase ? ` · ${row.phase}` : ''}`}
                      onClick={() => pick(row.asset, row.path)}
                    >
                      <img src={mediaUrl(row.path)} alt={row.asset.name} loading="lazy" />
                      <span className="ref-tile-name">{row.asset.name}</span>
                      {row.phase ? <span className="ref-tile-phase">{row.phase}</span> : null}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
