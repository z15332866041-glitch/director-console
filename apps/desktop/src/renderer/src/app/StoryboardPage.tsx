import { useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

interface Result {
  segments: number
  shots: number
  totalSec: number
  notes: string[]
}

export function StoryboardPage({ project }: { project: Project | null }): React.JSX.Element {
  const [result, setResult] = useState<Result | null>(null)
  const [from, setFrom] = useState('1')
  const [to, setTo] = useState('1')
  const [busy, setBusy] = useState(false)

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
    } else {
      toast.error(`${r.error.code}: ${r.error.message}`)
    }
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
        先完成剧本结构化抽取，再生成分镜。镜头按整镜装段（15s 容器、内容窗 −1s），装不下自动后移。
      </p>

      <div className="row">
        <Button type="button" onClick={() => void run('all')} disabled={busy}>
          生成全片
        </Button>
        <Input value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: 90 }} />
        <span className="muted">到</span>
        <Input value={to} onChange={(e) => setTo(e.target.value)} style={{ maxWidth: 90 }} />
        <Button type="button" variant="ghost" onClick={() => void run('batch')} disabled={busy}>
          生成本批
        </Button>
      </div>

      {!result ? (
        <EmptyState title="还没有分镜" hint="生成后可到 015 的表格里改景别/机位/画面/台词。" />
      ) : (
        <>
          <dl className="meta">
            <dt>段数</dt>
            <dd>{result.segments}</dd>
            <dt>镜头数</dt>
            <dd>{result.shots}</dd>
            <dt>内容总时长</dt>
            <dd>{result.totalSec}s</dd>
          </dl>
          {result.notes.length ? (
            <div className="panel-inner">
              <h3>建议确认</h3>
              <ul>
                {result.notes.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      )}
    </section>
  )
}
