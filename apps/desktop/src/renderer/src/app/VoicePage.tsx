import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

interface Sample {
  id: string
  character: string
  samplePath: string | null
  durationSec: number | null
  isLead: boolean
  priority: number
  notes: string | null
}

export function VoicePage({ project }: { project: Project | null }): React.JSX.Element {
  const [characters, setCharacters] = useState<string[]>([])
  const [samples, setSamples] = useState<Sample[]>([])
  const [character, setCharacter] = useState('')
  const [sourcePath, setSourcePath] = useState('')
  const [duration, setDuration] = useState(10)
  const [isLead, setIsLead] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.voice.list({ projectPath: project.path })
    if (r.ok) {
      setCharacters(r.data.characters)
      setSamples(r.data.samples)
      if (!character && r.data.characters[0]) setCharacter(r.data.characters[0])
    }
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const add = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.voice.add({
      projectPath: project.path,
      character,
      sourcePath: sourcePath.trim(),
      durationSec: duration,
      isLead
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已绑定 ${r.data.character} ${r.data.durationSec}s 样本`)
      setSourcePath('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const toggleLead = async (s: Sample): Promise<void> => {
    if (!project) return
    const r = await window.dc.voice.update({ projectPath: project.path, id: s.id, isLead: !s.isLead })
    if (r.ok) void load()
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const remove = async (s: Sample): Promise<void> => {
    if (!project) return
    const r = await window.dc.voice.remove({ projectPath: project.path, id: s.id })
    if (r.ok) void load()
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>音色</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>角色音色样本</h2>
      <p className="subtitle">每条 2–15s；主角建议 10s，配角 5s；H3 一次最多 3 条、合计 ≤15s。</p>

      <div className="row">
        <Select value={character} onChange={(e) => setCharacter(e.target.value)}>
          {characters.length === 0 ? <option value="">（先做结构化抽取）</option> : null}
          {characters.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Input placeholder="音频文件绝对路径，如 D:\\voice\\xiaoming.wav" value={sourcePath} onChange={(e) => setSourcePath(e.target.value)} style={{ minWidth: 320 }} />
        <Select value={String(duration)} onChange={(e) => setDuration(Number(e.target.value))}>
          <option value="5">5s（配角）</option>
          <option value="10">10s（主角/单人）</option>
        </Select>
        <label className="muted">
          <input type="checkbox" checked={isLead} onChange={(e) => setIsLead(e.target.checked)} /> 主角
        </label>
        <Button type="button" onClick={() => void add()} disabled={busy || !character || !sourcePath.trim()}>
          绑定样本
        </Button>
      </div>

      {samples.length === 0 ? (
        <EmptyState title="还没有音色样本" hint="按角色绑定 5s 或 10s 的自我介绍音频。" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>角色</th>
              <th>时长</th>
              <th>主角</th>
              <th>文件</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {samples.map((s) => (
              <tr key={s.id}>
                <td>{s.character}</td>
                <td>{s.durationSec}s</td>
                <td>
                  <input type="checkbox" checked={s.isLead} onChange={() => void toggleLead(s)} />
                </td>
                <td className="muted">{s.samplePath}</td>
                <td>
                  <Button type="button" variant="ghost" onClick={() => void remove(s)}>
                    解绑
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
