import { useEffect, useState } from 'react'
import type { Project, RecentProject } from '@dc/contracts'
import { Input, Button, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

export function ProjectPage({ onOpened }: { onOpened: (p: Project) => void }): React.JSX.Element {
  const [recent, setRecent] = useState<RecentProject[]>([])
  const [name, setName] = useState('')
  const [path, setPath] = useState('')
  const [aspect, setAspect] = useState('16:9')
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    const r = await window.dc.project.listRecent()
    if (r.ok) setRecent(r.data)
  }

  useEffect(() => {
    void load()
  }, [])

  const create = async (): Promise<void> => {
    if (!name.trim() || !path.trim()) {
      toast.warn('请填写项目名与目录')
      return
    }
    setBusy(true)
    const r = await window.dc.project.create({ name: name.trim(), path: path.trim(), aspect })
    setBusy(false)
    if (r.ok) {
      onOpened(r.data.project)
      toast.ok(`项目已创建：${r.data.project.name}${r.data.warnings.length ? `（${r.data.warnings[0]}）` : ''}`)
      void load()
    } else {
      toast.error(`${r.error.code}: ${r.error.message}`)
    }
  }

  const open = async (p: string): Promise<void> => {
    setBusy(true)
    const r = await window.dc.project.open({ path: p })
    setBusy(false)
    if (r.ok) {
      onOpened(r.data)
      toast.ok(`已打开：${r.data.name}`)
    } else {
      toast.error(`${r.error.code}: ${r.error.message}`)
    }
  }

  const pick = async (): Promise<void> => {
    const r = await window.dc.project.pickDirectory()
    if (r.ok && r.data) setPath(r.data)
  }

  return (
    <section className="panel">
      <h2>项目</h2>
      <p className="subtitle">一个项目 = 一个文件夹 + 一个 Git 仓库 + 一个 SQLite 库。</p>

      <div className="row">
        <Input placeholder="项目名" value={name} onChange={(e) => setName(e.target.value)} />
        <Input placeholder="项目目录（绝对路径）" value={path} onChange={(e) => setPath(e.target.value)} />
        <Button type="button" onClick={() => void pick()} disabled={busy}>
          选择目录
        </Button>
        <Select value={aspect} onChange={(e) => setAspect(e.target.value)} aria-label="生成比例">
          <option value="16:9">16:9 横屏</option>
          <option value="9:16">9:16 竖屏</option>
          <option value="21:9">21:9 宽银幕</option>
          <option value="3:4">3:4 竖版</option>
          <option value="4:3">4:3 横版</option>
          <option value="1:1">1:1 方形</option>
        </Select>
        <Button type="button" onClick={() => void create()} disabled={busy}>
          新建项目
        </Button>
      </div>

      <h3 className="subtitle">最近项目</h3>
      {recent.length === 0 ? (
        <EmptyState title="暂无最近项目" hint="新建一个项目，会生成目录骨架、Git 仓库与数据库。" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>项目</th>
              <th>路径</th>
              <th>状态</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {recent.map((r) => (
              <tr key={r.path}>
                <td>{r.name}</td>
                <td className="muted">{r.path}</td>
                <td>{r.missing ? '目录缺失' : '可用'}</td>
                <td>
                  <Button type="button" variant="ghost" disabled={busy || r.missing} onClick={() => void open(r.path)}>
                    打开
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
