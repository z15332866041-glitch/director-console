import { useEffect, useState } from 'react'
import type { Project, ShotDraft } from '@dc/contracts'
import { Button, Input } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { confirmDialog, toast } from '../ui/feedback'
import { VirtualList } from '../ui/Table'

interface Row {
  id: string
  segmentNo: number
  no: number
  durSec: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
  sound: string | null
}

interface Result {
  segments: number
  shots: number
  totalSec: number
  notes: string[]
}

export function StoryboardPage({ project }: { project: Project | null }): React.JSX.Element {
  const [rows, setRows] = useState<Row[]>([])
  const [draft, setDraft] = useState<ShotDraft[]>([])
  const [result, setResult] = useState<Result | null>(null)
  const [from, setFrom] = useState('1')
  const [to, setTo] = useState('1')
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<{ level: string; code: string; message: string }[]>([])
  const [summary, setSummary] = useState<{ errors: number; warnings: number } | null>(null)
  const [locked, setLocked] = useState(false)
  const [version, setVersion] = useState(0)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.storyboard.get({ projectPath: project.path })
    if (!r.ok) return
    const segs = (r.data as { segments: { no: number; status: string; version: number; shots: Row[] }[] }).segments
    const flat = segs.flatMap((s) => s.shots)
    setLocked(segs.length > 0 && segs.every((s) => s.status === 'locked'))
    setVersion(segs.reduce((a, s) => Math.max(a, s.version), 0))
    setRows(flat)
    setDraft(
      flat.map((s) => ({
        sceneIndex: 1,
        size: s.size ?? undefined,
        camera: s.camera ?? undefined,
        visual: s.visual,
        line: s.line ?? undefined,
        speaker: s.speaker ?? undefined,
        sound: s.sound ?? undefined,
        durSec: s.durSec
      }))
    )
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const run = async (mode: 'all' | 'batch'): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.storyboard.generate({
      projectPath: project.path,
      mode,
      ...(mode === 'batch' ? { sceneFrom: Number(from), sceneTo: Number(to) } : {})
    })
    setBusy(false)
    if (r.ok) {
      setResult(r.data)
      toast.ok(`已生成：${r.data.segments} 段 / ${r.data.shots} 镜 / ${r.data.totalSec}s`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const save = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.storyboard.save({ projectPath: project.path, shots: draft })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已保存：${r.data.segments} 段 / ${r.data.shots} 镜（自动重排）`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const lock = async (): Promise<void> => {
    if (!project) return
    const ok = await confirmDialog('锁版分镜', '锁版后本版本不可再改，会生成快照与 Git tag。继续？')
    if (!ok) return
    setBusy(true)
    const r = await window.dc.storyboard.lock({ projectPath: project.path })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已锁版 v${r.data.version}（warn ${r.data.warnings}）`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const validate = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.storyboard.validate({ projectPath: project.path })
    setBusy(false)
    if (r.ok) {
      setIssues(r.data.issues)
      setSummary({ errors: r.data.errors, warnings: r.data.warnings })
      toast.ok(`校验完成：${r.data.errors} error / ${r.data.warnings} warn`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const patch = (i: number, p: Partial<ShotDraft>): void => {
    const next = draft.slice()
    next[i] = { ...next[i]!, ...p }
    setDraft(next)
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>分镜</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>分镜</h2>
      <p className="subtitle">
        整镜装段（15s 容器、内容窗 −1s）；改时长或增删镜头后保存会自动重排。表格支持 1000+ 行虚拟滚动。
      </p>

      <div className="row">
        <Button type="button" onClick={() => void run('all')} disabled={busy || locked}>
          生成全片
        </Button>
        <Input value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: 80 }} />
        <span className="muted">到</span>
        <Input value={to} onChange={(e) => setTo(e.target.value)} style={{ maxWidth: 80 }} />
        <Button type="button" variant="ghost" onClick={() => void run('batch')} disabled={busy || locked}>
          生成本批
        </Button>
        <Button type="button" onClick={() => void save()} disabled={busy || draft.length === 0 || locked}>
          保存修改
        </Button>
        <Button type="button" variant="ghost" onClick={() => void validate()} disabled={busy}>
          校验
        </Button>
        <Button type="button" onClick={() => void lock()} disabled={busy || draft.length === 0 || locked}>
          {locked ? `已锁版 v${version}` : '锁版'}
        </Button>
        <span className="muted">{draft.length} 镜</span>
      </div>

      {result?.notes.length ? (
        <div className="panel-inner">
          <h3>建议确认</h3>
          <ul>
            {result.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {summary ? (
        <div className="panel-inner">
          <h3>
            校验结果：{summary.errors} error / {summary.warnings} warn
          </h3>
          {issues.length === 0 ? (
            <p className="muted">没有发现问题。</p>
          ) : (
            <ul className="issue-list">
              {issues.map((it, i) => (
                <li key={i} className={`issue-${it.level}`}>
                  [{it.level}] {it.code} — {it.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {draft.length === 0 ? (
        <EmptyState title="还没有分镜" hint="先完成剧本结构化抽取，再点“生成全片”。" />
      ) : (
        <div className="board">
          <div className="board-head">
            <span>段</span>
            <span>景别</span>
            <span>机位</span>
            <span>画面</span>
            <span>台词</span>
            <span>说话人</span>
            <span>时长</span>
            <span />
          </div>
          <VirtualList
            items={draft}
            rowHeight={40}
            height={460}
            render={(s, i) => (
              <div className="board-row">
                <span className="muted">{rows[i]?.segmentNo ?? '-'}</span>
                <Input value={s.size ?? ''} onChange={(e) => patch(i, { size: e.target.value })} />
                <Input value={s.camera ?? ''} onChange={(e) => patch(i, { camera: e.target.value })} />
                <Input value={s.visual} onChange={(e) => patch(i, { visual: e.target.value })} />
                <Input value={s.line ?? ''} onChange={(e) => patch(i, { line: e.target.value })} />
                <Input value={s.speaker ?? ''} onChange={(e) => patch(i, { speaker: e.target.value })} />
                <Input
                  type="number"
                  step="0.1"
                  value={s.durSec}
                  onChange={(e) => patch(i, { durSec: Number(e.target.value) })}
                />
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    const next = draft.slice()
                    next.splice(i, 1)
                    setDraft(next)
                  }}
                >
                  删
                </Button>
              </div>
            )}
          />
          <Button
            type="button"
            variant="ghost"
            onClick={() => setDraft([...draft, { sceneIndex: 1, visual: '新镜头', durSec: 3 }])}
          >
            + 镜头
          </Button>
        </div>
      )}
    </section>
  )
}
