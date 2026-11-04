import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

interface Row {
  id: string
  name: string
  importance: 'lead' | 'support' | 'npc'
  stats: { segments: number; shots: number; lines: number }
  samples: { id: string; path: string; durationSec: number; isLead: boolean }[]
}

const LABEL: Record<Row['importance'], string> = { lead: '主角', support: '配角', npc: 'NPC' }

export function CharacterPage({ project }: { project: Project | null }): React.JSX.Element {
  const [rows, setRows] = useState<Row[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [path, setPath] = useState('')
  const [duration, setDuration] = useState('10')
  const [target, setTarget] = useState<string | null>(null)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.character.list({ projectPath: project.path })
    if (r.ok) setRows(r.data as Row[])
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  useEffect(() => {
    void load()
  }, [project])

  if (!project) return <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />

  const add = async (): Promise<void> => {
    if (!name.trim()) return
    setBusy(true)
    const r = await window.dc.character.upsert({ projectPath: project.path, name: name.trim(), importance: 'support' })
    setBusy(false)
    if (r.ok) {
      setName('')
      toast.ok('已添加角色')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const setImp = async (row: Row, importance: Row['importance']): Promise<void> => {
    const r = await window.dc.character.setImportance({ projectPath: project.path, name: row.name, importance })
    if (r.ok) void load()
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const upload = async (): Promise<void> => {
    if (!target || !path.trim()) {
      toast.warn('先点某个角色的「上传音色」，并填音频绝对路径')
      return
    }
    setBusy(true)
    const r = await window.dc.voice.add({
      projectPath: project.path,
      character: target,
      sourcePath: path.trim(),
      durationSec: Number(duration) || 10,
      isLead: rows.find((x) => x.name === target)?.importance === 'lead'
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已绑定 ${target} 的音色`)
      setPath('')
      setTarget(null)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  return (
    <section className="panel">
      <h2>角色库</h2>
      <p className="subtitle">
        每个角色维护一次：重要度决定音频预算（主角 10s、配角 5s、NPC 默认不占），音色绑定后生成时自动调用。
      </p>

      <div className="row">
        <Input placeholder="新角色名" value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="button" onClick={() => void add()} disabled={busy || !name.trim()}>
          添加角色
        </Button>
        <Button type="button" variant="ghost" onClick={() => void load()} disabled={busy}>
          刷新
        </Button>
      </div>

      {rows.length === 0 ? (
        <EmptyState title="还没有角色" hint="导入剧本并抽取，或手动添加角色。" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>角色</th>
              <th>重要度</th>
              <th>出场</th>
              <th>音色</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td>
                  <Select value={r.importance} onChange={(e) => void setImp(r, e.target.value as Row['importance'])}>
                    {(Object.keys(LABEL) as Row['importance'][]).map((k) => (
                      <option key={k} value={k}>
                        {LABEL[k]}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="muted">
                  {r.stats.segments} 段 / {r.stats.shots} 镜 / {r.stats.lines} 句
                </td>
                <td className="muted">
                  {r.samples.length === 0
                    ? '未绑定'
                    : r.samples.map((s) => `${s.durationSec}s`).join('、')}
                </td>
                <td>
                  <Button type="button" variant="ghost" onClick={() => setTarget(r.name)}>
                    上传音色
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {target ? (
        <div className="notice notice-warn">
          <strong>给「{target}」绑定音色</strong>
          <div className="row">
            <Input placeholder="音频绝对路径（wav/mp3，2–15s）" value={path} onChange={(e) => setPath(e.target.value)} style={{ flex: 1 }} />
            <Input placeholder="时长秒" value={duration} onChange={(e) => setDuration(e.target.value)} style={{ width: 90 }} />
            <Button type="button" onClick={() => void upload()} disabled={busy || !path.trim()}>
              绑定
            </Button>
            <Button type="button" variant="ghost" onClick={() => setTarget(null)}>
              取消
            </Button>
          </div>
          <span className="hint">主角建议 10s；5s 实测音色会漂移，只建议配角使用。</span>
        </div>
      ) : null}
    </section>
  )
}
