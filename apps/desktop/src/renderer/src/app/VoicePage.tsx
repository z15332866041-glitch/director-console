import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'
import { AUDIO_RULES } from '../ui/roleRules'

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
  const [target, setTarget] = useState<'h3' | 'seedance-2.0' | 'seedance-2.5'>('h3')
  const [alloc, setAlloc] = useState<
    {
      segmentNo: number
      speakers: string[]
      clips: { character: string; durationSec: number }[]
      totalSec: number
      missing: string[]
      target: string
      valid: boolean
      problem: string
    }[]
  >([])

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

  const allocate = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.voice.allocateAll({ projectPath: project.path, target })
    setBusy(false)
    if (r.ok) {
      setAlloc(r.data)
      toast.ok(`已计算 ${r.data.length} 段参考音频分配`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const exportAudio = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.voice.exportAudio({ projectPath: project.path, target })
    setBusy(false)
    if (r.ok) toast.ok(`已导出 ${r.data.clips} 条配音轨 / ${r.data.segments} 段`)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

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
      <p className="subtitle">每条 2–15s；H3 一次最多 3 条、合计 ≤15s。{AUDIO_RULES.join('')}</p>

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
          <option value="10">10s（主角/单人）</option>
        </Select>
        <label className="muted">
          <input type="checkbox" checked={isLead} onChange={(e) => setIsLead(e.target.checked)} /> 主角
        </label>
        <Button type="button" onClick={() => void add()} disabled={busy || !character || !sourcePath.trim()}>
          绑定样本
        </Button>
      </div>

      <div className="row">
        <Select value={target} onChange={(e) => setTarget(e.target.value as 'h3' | 'seedance-2.0' | 'seedance-2.5')}>
          <option value="h3">H3（≤3 条 / 15s）</option>
          <option value="seedance-2.0">Seedance 2.0（≤3 条 / 15s，不能仅音频）</option>
          <option value="seedance-2.5">Seedance 2.5（≤10 条 / 30s）</option>
        </Select>
        <Button type="button" variant="ghost" onClick={() => void allocate()} disabled={busy}>
          计算本片音频分配
        </Button>
        <Button type="button" variant="ghost" onClick={() => void exportAudio()} disabled={busy}>
          导出配音轨与试听清单
        </Button>
        <span className="muted">规则：10s 或没有；只有主角给主角、只有配角给配角、两者同段只给主角；NPC 不参与</span>
      </div>

      {alloc.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>段</th>
              <th>说话人</th>
              <th>分配</th>
              <th>合计</th>
              <th>缺口</th>
              <th>校验</th>
            </tr>
          </thead>
          <tbody>
            {alloc.map((a) => (
              <tr key={a.segmentNo}>
                <td>{a.segmentNo}</td>
                <td>{a.speakers.join('、') || '—'}</td>
                <td>{a.clips.map((c) => `${c.character} ${c.durationSec}s`).join(' + ') || '—'}</td>
                <td>{a.totalSec}s</td>
                <td className={a.missing.length ? 'issue-warn' : 'muted'}>{a.missing.join('、') || '无'}</td>
                <td className={a.valid ? 'muted' : 'issue-warn'}>{a.valid ? '通过' : a.problem}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      {samples.length === 0 ? (
        <EmptyState title="还没有音色样本" hint="按角色绑定 10s 样本；NPC 不参与分配。" />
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
                <td className={Number(s.durationSec ?? 0) < 10 ? 'issue-warn' : undefined}>
                  {s.durationSec}s{Number(s.durationSec ?? 0) < 10 ? '（不足 10s，视为无效）' : ''}
                </td>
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
