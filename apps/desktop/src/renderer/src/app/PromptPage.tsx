import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

interface Style {
  id: string
  displayName: string
  version: string
  model?: string
}

interface Segment {
  no: number
  text: string
  rev: number
  styleId: string | null
  edited: boolean
}

export function PromptPage({ project }: { project: Project | null }): React.JSX.Element {
  const [styles, setStyles] = useState<Style[]>([])
  const [styleId, setStyleId] = useState('minimax-h3')
  const [segments, setSegments] = useState<Segment[]>([])
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.prompt.list({ projectPath: project.path })
    if (r.ok) setSegments(r.data)
  }

  useEffect(() => {
    void window.dc.prompt.styles().then((r) => {
      if (r.ok) {
        setStyles(r.data)
        if (r.data[0]) setStyleId(r.data[0].id)
      }
    })
  }, [])

  useEffect(() => {
    void load()
  }, [project?.path])

  const render = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.prompt.render({ projectPath: project.path, styleId })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已渲染 ${r.data.segments.length} 段（会覆盖手改，生成新 rev）`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const save = async (seg: Segment): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.prompt.save({ projectPath: project.path, no: seg.no, text: seg.text })
    setBusy(false)
    if (r.ok) {
      toast.ok(`第 ${seg.no} 段已保存 rev${r.data.rev}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const patch = (no: number, text: string): void => {
    setSegments(segments.map((s) => (s.no === no ? { ...s, text } : s)))
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>提示词</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>提示词</h2>
      <p className="subtitle">
        按当前分镜渲染四套模板之一；可逐段手改并保存（写回 `提示词/段-XXX.md`，每次保存/渲染新增 rev）。
      </p>

      <div className="row">
        <Select value={styleId} onChange={(e) => setStyleId(e.target.value)}>
          {styles.map((s) => (
            <option key={s.id} value={s.id}>
              {s.displayName}（{s.version}）
            </option>
          ))}
        </Select>
        <Button type="button" onClick={() => void render()} disabled={busy}>
          {busy ? '处理中…' : '重新渲染全部段'}
        </Button>
        <span className="muted">重渲染会覆盖手改，但旧版本保留在 rev 历史</span>
      </div>

      {segments.length === 0 ? (
        <EmptyState title="还没有提示词" hint="先在分镜页生成分镜，再点“重新渲染全部段”。" />
      ) : (
        segments.map((s) => (
          <div key={s.no} className="prompt-block">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', margin: '0 0 6px' }}>
              <strong>
                第 {s.no} 段 · rev{s.rev} {s.edited ? '· 手改' : '· 模板'}
              </strong>
              <Button type="button" variant="ghost" onClick={() => void save(s)} disabled={busy}>
                保存本段
              </Button>
            </div>
            <textarea
              className="prompt-editor"
              value={s.text}
              onChange={(e) => patch(s.no, e.target.value)}
              rows={10}
            />
          </div>
        ))
      )}
    </section>
  )
}
