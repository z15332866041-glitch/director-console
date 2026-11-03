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

export function PromptPage({ project }: { project: Project | null }): React.JSX.Element {
  const [styles, setStyles] = useState<Style[]>([])
  const [styleId, setStyleId] = useState('minimax-h3')
  const [segments, setSegments] = useState<{ no: number; text: string }[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.dc.prompt.styles().then((r) => {
      if (r.ok) {
        setStyles(r.data)
        if (r.data[0]) setStyleId(r.data[0].id)
      }
    })
  }, [])

  const render = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.prompt.render({ projectPath: project.path, styleId })
    setBusy(false)
    if (r.ok) {
      setSegments(r.data.segments)
      toast.ok(`已渲染 ${r.data.segments.length} 段到 提示词/`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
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
      <p className="subtitle">按当前分镜渲染四套模板之一；输出到 `提示词/段-XXX.md`，变量缺失会直接报错。</p>

      <div className="row">
        <Select value={styleId} onChange={(e) => setStyleId(e.target.value)}>
          {styles.map((s) => (
            <option key={s.id} value={s.id}>
              {s.displayName}（{s.version}）
            </option>
          ))}
        </Select>
        <Button type="button" onClick={() => void render()} disabled={busy}>
          {busy ? '渲染中…' : '渲染全部段'}
        </Button>
      </div>

      {segments.length === 0 ? (
        <EmptyState title="还没有渲染结果" hint="先在分镜页生成/编辑分镜，再回来渲染。" />
      ) : (
        segments.map((s) => (
          <details key={s.no} className="prompt-block">
            <summary>第 {s.no} 段 · {s.text.length} 字</summary>
            <pre>{s.text}</pre>
          </details>
        ))
      )}
    </section>
  )
}
