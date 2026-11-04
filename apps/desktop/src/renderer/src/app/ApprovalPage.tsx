import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'

interface Row {
  segmentNo: number
  version: number
  file: string | null
  verdict: string | null
  note: string | null
  at: string | null
}

export function ApprovalPage({ project }: { project: Project | null }): React.JSX.Element {
  const [rows, setRows] = useState<Row[]>([])
  const [notes, setNotes] = useState<Record<number, string>>({})
  const [busy, setBusy] = useState(false)
  const [onlyIssues, setOnlyIssues] = useState(false)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.approval.list({ projectPath: project.path })
    if (r.ok) setRows(r.data)
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const batchPass = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.approval.batchPass({ projectPath: project.path })
    if (r.ok) {
      toast.ok(`批量通过 ${r.data.passed} 段，跳过 ${r.data.skipped} 段`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const submit = async (segmentNo: number, verdict: 'pass' | 'reject'): Promise<void> => {
    if (!project) return
    const note = (notes[segmentNo] ?? '').trim()
    setBusy(true)
    const r = await window.dc.approval.submit({
      projectPath: project.path,
      segmentNo,
      verdict,
      ...(note ? { note } : {})
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`第 ${segmentNo} 段已${verdict === 'pass' ? '通过' : '驳回'}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>审批</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>逐段审批</h2>
      <p className="subtitle">看最新生成版本，通过或驳回；驳回必须写原因。</p>
      <div className="row">
        <Button type="button" variant="ghost" onClick={() => void batchPass()} disabled={busy}>
          整批通过
        </Button>
        <label className="muted">
          <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> 只看问题段
        </label>
      </div>

      {rows.length === 0 ? (
        <EmptyState title="还没有分段" hint="先完成剧本与分镜。" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>段</th>
              <th>版本</th>
              <th>文件</th>
              <th>审批</th>
              <th>原因</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows
              .filter((r) => !onlyIssues || r.verdict !== 'pass')
              .map((r) => (
              <tr key={r.segmentNo}>
                <td>{r.segmentNo}</td>
                <td>v{r.version || '—'}</td>
                <td className="muted">
                  {r.file ? <video className="approval-video" src={mediaUrl(r.file)} controls preload="metadata" /> : '—'}
                </td>
                <td>
                  {r.verdict === 'pass' ? '通过' : r.verdict === 'reject' ? '驳回' : '待审'}
                </td>
                <td>
                  <Input
                    value={notes[r.segmentNo] ?? ''}
                    onChange={(e) => setNotes({ ...notes, [r.segmentNo]: e.target.value })}
                    placeholder="驳回原因"
                  />
                </td>
                <td>
                  <Button type="button" variant="ghost" disabled={busy || !r.file} onClick={() => void submit(r.segmentNo, 'pass')}>
                    通过
                  </Button>
                  <Button type="button" variant="ghost" disabled={busy || !r.file} onClick={() => void submit(r.segmentNo, 'reject')}>
                    驳回
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
