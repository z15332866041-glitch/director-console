import { useEffect, useMemo, useState } from 'react'
import { Button, Input } from '../ui/primitives'
import { Modal } from '../ui/feedback'
import {
  importRowConflicts,
  mergeImportRows,
  patchImportRowTitle,
  removeImportRow
} from './episodeStore'
import type { ImportRowDraft } from './episodeStore'

/**
 * 导入确认弹窗：列出识别到的集（集号 / 可编辑标题 / 字数），可多选合并、可删集。
 * 确认才调 script.importEpisodesConfirm 写库；取消不写库。
 */
export function EpisodeImportDialog({
  open,
  initialRows,
  notes,
  busy,
  onCancel,
  onConfirm
}: {
  open: boolean
  initialRows: ImportRowDraft[]
  notes?: string[]
  busy: boolean
  onCancel: () => void
  onConfirm: (rows: ImportRowDraft[]) => void
}): React.JSX.Element {
  const [rows, setRows] = useState<ImportRowDraft[]>(initialRows)
  const [selected, setSelected] = useState<number[]>([])

  useEffect(() => {
    if (open) {
      setRows(initialRows)
      setSelected([])
    }
  }, [open, initialRows])

  const totalChars = rows.reduce((sum, row) => sum + row.chars, 0)
  // 选中的集可能被删掉，按当前行过滤，避免拿旧集号合并
  const checked = useMemo(() => selected.filter((no) => rows.some((row) => row.no === no)), [selected, rows])
  const conflicts = useMemo(() => importRowConflicts(rows), [rows])
  const canMerge = !busy && checked.length >= 2
  const canConfirm = !busy && rows.length > 0 && conflicts.length === 0

  const toggle = (no: number): void => {
    setSelected((prev) => (prev.includes(no) ? prev.filter((x) => x !== no) : [...prev, no]))
  }

  const mergeSelected = (): void => {
    if (!canMerge) return
    setRows((prev) => mergeImportRows(prev, checked))
    setSelected([])
  }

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
            disabled={!canConfirm}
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
        {notes?.length ? (
          <div className="callout callout-info" style={{ marginBottom: 8 }}>
            <strong>精炼分集说明</strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {notes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="import-episodes-tools">
          <Button type="button" variant="ghost" disabled={!canMerge} onClick={mergeSelected}>
            合并所选集（{checked.length}）
          </Button>
          <span className="inline-note">勾选 2 集及以上可合并：集号取第一个，正文按顺序用空行拼接</span>
        </div>
        <div className="import-episodes-list">
          {rows.map((row) => {
            const isChecked = checked.includes(row.no)
            return (
              <div key={row.no} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div className={isChecked ? 'import-episode-row is-selected' : 'import-episode-row'}>
                  <input
                    type="checkbox"
                    className="import-episode-check"
                    checked={isChecked}
                    disabled={busy}
                    aria-label={`选择第 ${row.no} 集`}
                    onChange={() => toggle(row.no)}
                  />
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
                {row.summary || row.hook ? (
                  <div className="muted" style={{ fontSize: 12, paddingLeft: 28 }}>
                    {row.summary ? <span>核心冲突：{row.summary}</span> : null}
                    {row.summary && row.hook ? ' ｜ ' : null}
                    {row.hook ? <span>集尾钩子：{row.hook}</span> : null}
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
        {conflicts.length > 0 ? (
          <p className="inline-error" role="alert">
            集号冲突：第 {conflicts.map((no) => String(no).padStart(2, '0')).join('、')} 集重复，请先合并或删除重复项
          </p>
        ) : null}
        {rows.length === 0 ? <p className="inline-note">至少保留一集</p> : null}
      </div>
    </Modal>
  )
}
