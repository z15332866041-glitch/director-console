import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Tag } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'
import { VideoPreview } from '../ui/VideoPreview'

interface Row {
  segmentNo: number
  version: number
  file: string | null
  verdict: string | null
  note: string | null
  at: string | null
}

function verdictTag(verdict: string | null): React.JSX.Element {
  if (verdict === 'pass') return <Tag tone="ok">通过</Tag>
  if (verdict === 'reject') return <Tag tone="danger">驳回</Tag>
  return <Tag>待审</Tag>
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
    else toast.error(`${r.error.code}: ${r.error.message}`)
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
    if (verdict === 'reject' && !note) {
      toast.warn(`驳回第 ${segmentNo} 段要写原因`)
      return
    }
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

  const passed = rows.filter((r) => r.verdict === 'pass').length
  const rejected = rows.filter((r) => r.verdict === 'reject').length
  const pending = rows.length - passed - rejected
  const noClip = rows.filter((r) => !r.file).length
  const visible = rows.filter((r) => !onlyIssues || r.verdict !== 'pass')

  return (
    <section className="panel">
      <h2>逐段审批</h2>
      <p className="subtitle">看每段最新成片，通过或驳回；驳回必须写原因。缺成片的段会被标出来，不会混进待审。</p>
      <div className="row">
        <Button type="button" variant="ghost" onClick={() => void batchPass()} disabled={busy}>
          整批通过
        </Button>
        <label className="muted">
          <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} /> 只看问题段
        </label>
        {rows.length > 0 ? (
          <span className="muted">
            共 {rows.length} 段：通过 {passed} · 驳回 {rejected} · 待审 {pending}
            {noClip > 0 ? `（其中 ${noClip} 段还没有成片）` : ''}
          </span>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <EmptyState title="还没有可审批的分段" hint="先在「分镜」页生成分段，再到「生成」页跑出成片。" />
      ) : visible.length === 0 ? (
        <p className="muted">当前筛选下没有需要处理的段，取消「只看问题段」可查看全部。</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>段</th>
              <th>版本</th>
              <th>成片预览</th>
              <th>审批</th>
              <th>原因</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.segmentNo}>
                <td>{r.segmentNo}</td>
                <td>v{r.version || '—'}</td>
                <td>
                  <VideoPreview file={r.file} emptyText="该段还没有成片，先去「生成」页出片" className="approval-video" />
                </td>
                <td>
                  {verdictTag(r.verdict)}
                  {r.at ? <div className="muted small">{r.at.slice(0, 19).replace('T', ' ')}</div> : null}
                </td>
                <td>
                  {r.verdict ? (
                    <span className="muted small">{r.note ?? '—'}</span>
                  ) : (
                    <Input
                      value={notes[r.segmentNo] ?? ''}
                      onChange={(e) => setNotes({ ...notes, [r.segmentNo]: e.target.value })}
                      placeholder="驳回原因"
                    />
                  )}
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
