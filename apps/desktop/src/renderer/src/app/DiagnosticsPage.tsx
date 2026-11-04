import { useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

interface Item {
  name: string
  ok: boolean
  detail: string
  hint?: string
}

export function DiagnosticsPage({ project }: { project: Project | null }): React.JSX.Element {
  const [items, setItems] = useState<Item[]>([])
  const [busy, setBusy] = useState(false)

  const run = async (): Promise<void> => {
    setBusy(true)
    const r = await window.dc.diagnostics.run({ ...(project ? { projectPath: project.path } : {}) })
    setBusy(false)
    if (r.ok) setItems(r.data.items)
    else setItems([{ name: '自检失败', ok: false, detail: `${r.error.code}: ${r.error.message}` }])
  }

  const exportBundle = async (): Promise<void> => {
    const r = await window.dc.diagnostics.export({ ...(project ? { projectPath: project.path } : {}) })
    if (r.ok) toast.ok(`诊断包已导出：${r.data.file}`)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const report = items.map((i) => `${i.ok ? 'OK  ' : 'FAIL'} ${i.name}: ${i.detail}`).join('\n')

  return (
    <section className="panel">
      <h2>环境自检</h2>
      <p className="subtitle">检查 Electron/Git/Python sidecar/模板/密钥/数据库/磁盘；出问题先跑这里。</p>
      <div className="row">
        <Button type="button" onClick={() => void run()} disabled={busy}>
          {busy ? '检查中…' : '运行自检'}
        </Button>
        {items.length ? (
          <Button type="button" variant="ghost" onClick={() => void navigator.clipboard.writeText(report)}>
            复制报告
          </Button>
        ) : null}
        <Button type="button" variant="ghost" onClick={() => void exportBundle()}>
          导出诊断包
        </Button>
      </div>
      {items.length === 0 ? (
        <EmptyState title="还没有自检结果" hint="点「运行自检」检查本机环境。" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>项</th>
              <th>状态</th>
              <th>详情</th>
              <th>怎么办</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.name}>
                <td>{i.name}</td>
                <td className={i.ok ? 'muted' : 'issue-warn'}>{i.ok ? '通过' : '失败'}</td>
                <td className="muted">{i.detail}</td>
                <td className="muted">{i.hint ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
