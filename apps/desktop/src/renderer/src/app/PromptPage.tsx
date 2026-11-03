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
  const [diff, setDiff] = useState<{ no: number; fromRev: number; toRev: number; lines: { type: string; text: string }[] } | null>(null)
  const [instr, setInstr] = useState<Record<number, string>>({})
  const [issues, setIssues] = useState<{ level: string; code: string; message: string }[] | null>(null)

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

  const exportDraft = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.prompt.exportDraft({ projectPath: project.path })
    if (r.ok) toast.ok(`草稿已导出：${r.data.segments} 段 → 提示词/草稿.md`)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const consistency = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.prompt.consistency({ projectPath: project.path })
    if (r.ok) {
      setIssues(r.data.issues)
      toast.ok(`一致性检查：${r.data.errors} error / ${r.data.warnings} warn`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const showDiff = async (no: number): Promise<void> => {
    if (!project) return
    const r = await window.dc.prompt.diff({ projectPath: project.path, no })
    if (r.ok) setDiff({ no, ...r.data })
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const rewrite = async (no: number): Promise<void> => {
    if (!project) return
    const instruction = (instr[no] ?? '').trim()
    if (!instruction) {
      toast.warn('先填写改写指令')
      return
    }
    setBusy(true)
    const r = await window.dc.prompt.chatEdit({ projectPath: project.path, no, instruction })
    setBusy(false)
    if (r.ok) {
      toast.ok(`第 ${no} 段已改写 rev${r.data.rev}`)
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
        <Button type="button" variant="ghost" onClick={() => void consistency()} disabled={busy}>
          一致性检查
        </Button>
        <Button type="button" variant="ghost" onClick={() => void exportDraft()} disabled={busy}>
          导出草稿
        </Button>
        <span className="muted">重渲染会覆盖手改，但旧版本保留在 rev 历史</span>
      </div>

      {issues ? (
        <div className="panel-inner">
          <h3>一致性结果</h3>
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

      {segments.length === 0 ? (
        <EmptyState title="还没有提示词" hint="先在分镜页生成分镜，再点“重新渲染全部段”。" />
      ) : (
        segments.map((s) => (
          <div key={s.no} className="prompt-block">
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', margin: '0 0 6px' }}>
              <strong>
                第 {s.no} 段 · rev{s.rev} {s.edited ? '· 手改' : '· 模板'}
              </strong>
              <span className="row" style={{ margin: 0, gap: 6 }}>
                <Button type="button" variant="ghost" onClick={() => void showDiff(s.no)} disabled={busy}>
                  对比上一版
                </Button>
                <Button type="button" variant="ghost" onClick={() => void save(s)} disabled={busy}>
                  保存本段
                </Button>
              </span>
            </div>
            <div className="row" style={{ margin: '0 0 6px' }}>
              <input
                className="input"
                placeholder="改写指令（如：更克制、缩短到 3 行）"
                value={instr[s.no] ?? ''}
                onChange={(e) => setInstr({ ...instr, [s.no]: e.target.value })}
              />
              <Button type="button" onClick={() => void rewrite(s.no)} disabled={busy}>
                AI 改写
              </Button>
            </div>
            {diff?.no === s.no ? (
              <div className="diff">
                <p className="muted">
                  rev{diff.fromRev} → rev{diff.toRev}
                </p>
                {diff.lines.map((l, i) => (
                  <div key={i} className={`diff-${l.type}`}>
                    {l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  '}
                    {l.text}
                  </div>
                ))}
              </div>
            ) : null}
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
