import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

interface Profile {
  id: string
  name: string
  provider: string
  workflowId: string
  slots: { nodeId: string; classType: string; fieldName: string; mediaType: string }[]
  summary: { text: number; image: number; audio: number }
}

export function GeneratePage({ project }: { project: Project | null }): React.JSX.Element {
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [name, setName] = useState('')
  const [workflowId, setWorkflowId] = useState('')
  const [graphJson, setGraphJson] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.workflow.list({ projectPath: project.path })
    if (r.ok) setProfiles(r.data)
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const add = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.workflow.import({
      projectPath: project.path,
      name: name.trim(),
      workflowId: workflowId.trim(),
      graphJson
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已导入：文本 ${r.data.summary.text} / 图 ${r.data.summary.image} / 音 ${r.data.summary.audio}`)
      setName('')
      setWorkflowId('')
      setGraphJson('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>生成</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>工作流档案</h2>
      <p className="subtitle">
        粘贴 RunningHub 的 ComfyUI API JSON，自动识别文本/图片/音频槽位；无音频槽位会显式提示（ADR-010）。
      </p>

      <div className="row">
        <Input placeholder="档案名（如 H3 标准）" value={name} onChange={(e) => setName(e.target.value)} />
        <Input placeholder="workflowId" value={workflowId} onChange={(e) => setWorkflowId(e.target.value)} />
      </div>
      <textarea
        className="prompt-editor"
        rows={8}
        placeholder='{"3":{"class_type":"CLIPTextEncode","inputs":{"text":"..."}}}'
        value={graphJson}
        onChange={(e) => setGraphJson(e.target.value)}
      />
      <div className="row">
        <Button type="button" onClick={() => void add()} disabled={busy || !graphJson.trim()}>
          导入档案
        </Button>
      </div>

      {profiles.length === 0 ? (
        <EmptyState title="还没有工作流档案" hint="导入一个 API JSON 后，生成调度会用到它。" />
      ) : (
        profiles.map((p) => (
          <div key={p.id} className="panel-inner" style={{ marginTop: 12 }}>
            <h3>
              {p.name} · {p.workflowId}
            </h3>
            <p className="muted">
              槽位：文本 {p.summary.text} / 图 {p.summary.image} / 音 {p.summary.audio}
            </p>
            {p.summary.audio === 0 ? (
              <p className="issue-warn">该工作流无音频槽位：参考音频不会注入，本段无声纹参考。</p>
            ) : null}
            <ul>
              {p.slots.map((s) => (
                <li key={`${s.nodeId}-${s.fieldName}`}>
                  #{s.nodeId} {s.classType} · {s.fieldName} → {s.mediaType}
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </section>
  )
}
