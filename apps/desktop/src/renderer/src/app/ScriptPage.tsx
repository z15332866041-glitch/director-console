import { useEffect, useState } from 'react'
import type { Project, ScriptStructured } from '@dc/contracts'
import { Button } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

export function ScriptPage({ project }: { project: Project | null }): React.JSX.Element {
  const [data, setData] = useState<ScriptStructured | null>(null)
  const [encoding, setEncoding] = useState<string>('')
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.script.get({ projectPath: project.path })
    if (r.ok && r.data) {
      const doc = r.data as { structured: ScriptStructured | null }
      setData(doc.structured)
    }
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const importScript = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.script.import({ projectPath: project.path })
    setBusy(false)
    if (r.ok) {
      setData(r.data.structured)
      setEncoding(r.data.encoding)
      toast.ok(`已导入：${r.data.structured.stats.scenes} 场 / ${r.data.structured.stats.chars} 字（${r.data.encoding}）`)
    } else {
      toast.error(`${r.error.code}: ${r.error.message}`)
    }
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>剧本</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div>
          <h2>剧本</h2>
          <p className="subtitle">
            {project.name} · 支持 txt / md / docx / pdf（编码自动识别；扫描件提示先 OCR）{encoding ? ` · 上次编码 ${encoding}` : ''}
          </p>
        </div>
        <Button type="button" onClick={() => void importScript()} disabled={busy}>
          {busy ? '导入中…' : '导入剧本'}
        </Button>
      </div>

      {!data ? (
        <EmptyState title="还没有剧本" hint="导入 txt 或 md，系统会识别编码、切分场景并落库。" />
      ) : (
        <>
          <dl className="meta">
            <dt>场景数</dt>
            <dd>{data.stats.scenes}</dd>
            <dt>字数</dt>
            <dd>{data.stats.chars}</dd>
          </dl>
          <div className="scene-list">
            {data.scenes.map((s) => (
              <article key={s.index} className="scene">
                <header>
                  <strong>{s.title}</strong>
                  <span className="muted">#{s.index}</span>
                </header>
                <p>{s.text.slice(0, 220)}{s.text.length > 220 ? '…' : ''}</p>
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
