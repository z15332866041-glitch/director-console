import { useEffect, useState } from 'react'
import type { Project, ScriptExtraction, ScriptStructured } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

type Draft = ScriptExtraction

export function ScriptPage({ project }: { project: Project | null }): React.JSX.Element {
  const [data, setData] = useState<ScriptStructured | null>(null)
  const [encoding, setEncoding] = useState<string>('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [transcript, setTranscript] = useState('')
  const [mediaPath, setMediaPath] = useState('')
  const [recon, setRecon] = useState<{
    coverage: number
    missing: { speaker: string; text: string }[]
    mismatched: { speaker: string; text: string; candidate: string }[]
  } | null>(null)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.script.get({ projectPath: project.path })
    if (r.ok && r.data) {
      const doc = r.data as { structured: ScriptStructured | null }
      setData(doc.structured)
      setDraft(doc.structured?.extraction ?? null)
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
      setDraft(r.data.structured.extraction ?? null)
      setEncoding(r.data.encoding)
      toast.ok(`已导入：${r.data.structured.stats.scenes} 场 / ${r.data.structured.stats.chars} 字（${r.data.encoding}）`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const extract = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.script.extract({ projectPath: project.path })
    setBusy(false)
    if (r.ok) {
      setDraft(r.data)
      setChecked({})
      toast.ok(`抽取完成：角色 ${r.data.characters.length} / 场景 ${r.data.scenes.length} / 台词 ${r.data.dialogue.length}`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const save = async (): Promise<void> => {
    if (!project || !draft) return
    setBusy(true)
    const r = await window.dc.script.saveExtraction({ projectPath: project.path, extraction: draft })
    setBusy(false)
    if (r.ok) toast.ok('已保存到 剧本/结构化.json')
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const transcribe = async (): Promise<void> => {
    if (!project) return
    if (!mediaPath.trim()) {
      toast.warn('先填音频/视频路径')
      return
    }
    setBusy(true)
    const r = await window.dc.script.transcribe({ projectPath: project.path, mediaPath: mediaPath.trim() })
    setBusy(false)
    if (r.ok) {
      setTranscript(r.data.text)
      toast.ok('转写完成，可直接对账')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const reconcile = async (): Promise<void> => {
    if (!project) return
    if (!transcript.trim()) {
      toast.warn('先粘贴 ASR 转写文本')
      return
    }
    setBusy(true)
    const r = await window.dc.script.reconcile({ projectPath: project.path, transcript })
    setBusy(false)
    if (r.ok) {
      setRecon(r.data)
      toast.ok(`对账完成：覆盖 ${(r.data.coverage * 100).toFixed(0)}%`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const skip = (): void => {
    toast.info('已跳过校验（不影响后续；013 接入分镜时会再提示）')
    window.location.hash = '#/storyboard'
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>剧本</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  const patch = (fn: (d: Draft) => void): void => {
    if (!draft) return
    const next = structuredClone(draft)
    fn(next)
    setDraft(next)
  }

  return (
    <section className="panel">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div>
          <h2>剧本</h2>
          <p className="subtitle">
            {project.name} · 支持 txt / md / docx / pdf（编码自动识别；扫描件提示先 OCR）
            {encoding ? ` · 上次编码 ${encoding}` : ''}
          </p>
        </div>
        <div className="row" style={{ margin: 0 }}>
          <Button type="button" onClick={() => void importScript()} disabled={busy}>
            {busy ? '处理中…' : '导入剧本'}
          </Button>
          <Button type="button" onClick={() => void extract()} disabled={busy || !data}>
            结构化抽取
          </Button>
        </div>
      </div>

      {!data ? (
        <EmptyState title="还没有剧本" hint="导入 txt / md / docx / pdf，系统会识别编码、切分场景并落库。" />
      ) : (
        <>
          <dl className="meta">
            <dt>场景数</dt>
            <dd>{data.stats.scenes}</dd>
            <dt>字数</dt>
            <dd>{data.stats.chars}</dd>
            <dt>文档类型</dt>
            <dd>{draft?.docType ?? '未抽取'}</dd>
          </dl>

          {draft ? (
            <>
              <div className="panel-inner">
                <h3>角色（{draft.characters.length}）</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>姓名</th>
                      <th>别名（逗号分隔）</th>
                      <th>外形</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {draft.characters.map((c, i) => (
                      <tr key={i}>
                        <td>
                          <Input
                            value={c.name}
                            onChange={(e) => patch((d) => { d.characters[i]!.name = e.target.value })}
                          />
                        </td>
                        <td>
                          <Input
                            value={c.aliases.join(',')}
                            onChange={(e) =>
                              patch((d) => {
                                d.characters[i]!.aliases = e.target.value.split(',').map((s) => s.trim()).filter(Boolean)
                              })
                            }
                          />
                        </td>
                        <td>
                          <Input
                            value={c.appearance ?? ''}
                            onChange={(e) => patch((d) => { d.characters[i]!.appearance = e.target.value })}
                          />
                        </td>
                        <td>
                          <Button type="button" variant="ghost" onClick={() => patch((d) => { d.characters.splice(i, 1) })}>
                            删
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => patch((d) => { d.characters.push({ name: '新角色', aliases: [] }) })}
                >
                  + 角色
                </Button>
              </div>

              <div className="panel-inner">
                <h3>场景（{draft.scenes.length}）</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>名称</th>
                      <th>年代</th>
                      <th>光线</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {draft.scenes.map((s, i) => (
                      <tr key={i}>
                        <td>
                          <Input value={s.name} onChange={(e) => patch((d) => { d.scenes[i]!.name = e.target.value })} />
                        </td>
                        <td>
                          <Input value={s.era ?? ''} onChange={(e) => patch((d) => { d.scenes[i]!.era = e.target.value })} />
                        </td>
                        <td>
                          <Input value={s.light ?? ''} onChange={(e) => patch((d) => { d.scenes[i]!.light = e.target.value })} />
                        </td>
                        <td>
                          <Button type="button" variant="ghost" onClick={() => patch((d) => { d.scenes.splice(i, 1) })}>
                            删
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Button type="button" variant="ghost" onClick={() => patch((d) => { d.scenes.push({ name: '新场景' }) })}>
                  + 场景
                </Button>
              </div>

              <div className="panel-inner">
                <h3>台词（{draft.dialogue.length}）</h3>
                <table className="table">
                  <thead>
                    <tr>
                      <th>场</th>
                      <th>说话人</th>
                      <th>台词</th>
                      <th>类型</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {draft.dialogue.map((l, i) => (
                      <tr key={l.id}>
                        <td style={{ width: 70 }}>
                          <Input
                            type="number"
                            value={l.sceneIndex}
                            onChange={(e) => patch((d) => { d.dialogue[i]!.sceneIndex = Number(e.target.value) })}
                          />
                        </td>
                        <td>
                          <Input value={l.speaker} onChange={(e) => patch((d) => { d.dialogue[i]!.speaker = e.target.value })} />
                        </td>
                        <td>
                          <Input value={l.text} onChange={(e) => patch((d) => { d.dialogue[i]!.text = e.target.value })} />
                        </td>
                        <td>
                          <Select
                            value={l.kind}
                            onChange={(e) =>
                              patch((d) => {
                                d.dialogue[i]!.kind = e.target.value as 'dialogue' | 'vo' | 'action'
                              })
                            }
                          >
                            <option value="dialogue">对白</option>
                            <option value="vo">画外</option>
                            <option value="action">动作</option>
                          </Select>
                        </td>
                        <td>
                          <Button type="button" variant="ghost" onClick={() => patch((d) => { d.dialogue.splice(i, 1) })}>
                            删
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    patch((d) => {
                      d.dialogue.push({
                        id: `manual-${d.dialogue.length + 1}`,
                        sceneIndex: 1,
                        speaker: '未知',
                        text: '',
                        kind: 'dialogue'
                      })
                    })
                  }
                >
                  + 台词
                </Button>
              </div>

              <div className="panel-inner">
                <h3>建议校验（可跳过，不阻塞）</h3>
                <ul className="check-list">
                  {draft.suggestions.map((sug) => (
                    <li key={sug}>
                      <label>
                        <input
                          type="checkbox"
                          checked={checked[sug] ?? false}
                          onChange={(e) => setChecked({ ...checked, [sug]: e.target.checked })}
                        />
                        {sug}
                      </label>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="panel-inner">
                <h3>台词对账（粘贴 ASR 转写，每行一句）</h3>
                <textarea
                  className="prompt-editor"
                  rows={6}
                  value={transcript}
                  onChange={(e) => setTranscript(e.target.value)}
                  placeholder="走\n等一下"
                />
                <div className="row">
                  <Input
                    placeholder="音频/视频绝对路径（用本机 ASR 转写）"
                    value={mediaPath}
                    onChange={(e) => setMediaPath(e.target.value)}
                    style={{ minWidth: 320 }}
                  />
                  <Button type="button" variant="ghost" onClick={() => void transcribe()} disabled={busy || !mediaPath.trim()}>
                    ASR 转写
                  </Button>
                  <Button type="button" onClick={() => void reconcile()} disabled={busy}>
                    对账
                  </Button>
                </div>
                {recon ? (
                  <div>
                    <p className="muted">覆盖 {Math.round(recon.coverage * 100)}%</p>
                    {recon.missing.length ? (
                      <p className="issue-warn">缺 {recon.missing.length} 条：{recon.missing.map((m) => m.text).slice(0, 5).join('、')}</p>
                    ) : null}
                    {recon.mismatched.length ? (
                      <p className="issue-warn">
                        疑 {recon.mismatched.length} 条：
                        {recon.mismatched.map((m) => `${m.text}≈${m.candidate}`).slice(0, 3).join('；')}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>

              <div className="row" style={{ marginTop: 16 }}>
                <Button type="button" onClick={() => void save()} disabled={busy}>
                  保存修改
                </Button>
                <Button type="button" variant="ghost" onClick={skip}>
                  跳过校验，继续
                </Button>
              </div>
            </>
          ) : null}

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
