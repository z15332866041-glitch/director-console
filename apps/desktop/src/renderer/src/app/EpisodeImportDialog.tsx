import { useEffect, useState } from 'react'
import { Button, Input } from '../ui/primitives'
import { Modal } from '../ui/feedback'
import { patchImportRowTitle, removeImportRow } from './episodeStore'
import type { ImportRowDraft } from './episodeStore'

/**
 * 导入确认弹窗：列出识别到的集（集号 / 可编辑标题 / 字数），可删集。
 * 确认才调 script.importEpisodesConfirm 写库；取消不写库。
 */
export function EpisodeImportDialog({
  open,
  initialRows,
  busy,
  onCancel,
  onConfirm
}: {
  open: boolean
  initialRows: ImportRowDraft[]
  busy: boolean
  onCancel: () => void
  onConfirm: (rows: ImportRowDraft[]) => void
}): React.JSX.Element {
  const [rows, setRows] = useState<ImportRowDraft[]>(initialRows)

  useEffect(() => {
    if (open) setRows(initialRows)
  }, [open, initialRows])

  const totalChars = rows.reduce((sum, row) => sum + row.chars, 0)

  return (
    <Modal
      open={open}
      title="确认导入分集"
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={busy || rows.length === 0}
            onClick={() => onConfirm(rows)}
          >
            {busy ? '导入中…' : `确认导入（${rows.length} 集）`}
          </Button>
        </>
      }
    >
      <div className="import-episodes">
        <div className="import-episodes-head">
          <span>{rows.length} 集</span>
          <span>{totalChars} 字</span>
        </div>
        <div className="import-episodes-list">
          {rows.map((row) => (
            <div key={row.no} className="import-episode-row">
              <span className="import-episode-no">第 {String(row.no).padStart(2, '0')} 集</span>
              <Input
                value={row.title}
                disabled={busy}
                aria-label={`第 ${row.no} 集标题`}
                onChange={(e) => setRows((prev) => patchImportRowTitle(prev, row.no, e.target.value))}
              />
              <span className="import-episode-chars">{row.chars} 字</span>
              <button
                type="button"
                className="btn btn-ghost"
                title="删除这一集"
                disabled={busy}
                onClick={() => setRows((prev) => removeImportRow(prev, row.no))}
              >
                删除
              </button>
            </div>
          ))}
        </div>
        {rows.length === 0 ? <p className="inline-note">至少保留一集</p> : null}
      </div>
    </Modal>
  )
}
