import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

export function ReportPage({ project }: { project: Project | null }): React.JSX.Element {
  const [md, setMd] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.report.get({ projectPath: project.path })
    if (r.ok) setMd(r.data.md)
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const exportDeliverables = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.export.deliverables({ projectPath: project.path })
    setBusy(false)
    if (r.ok) toast.ok(`已导出 ${r.data.files.length} 个文件到 交付/`)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generate = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.report.generate({ projectPath: project.path })
    setBusy(false)
    if (r.ok) {
      toast.ok(`报告已生成：${r.data.counts.segments ?? 0} 段 / ${r.data.counts.shots ?? 0} 镜`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>报告</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>生产报告</h2>
      <p className="subtitle">汇总分镜/提示词/审批/质检/用量/文件清单，输出 `报告/生产报告.md` 与 `manifest.json`。</p>
      <div className="row">
        <Button type="button" onClick={() => void generate()} disabled={busy}>
          {busy ? '生成中…' : '生成报告'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => void exportDeliverables()} disabled={busy}>
          导出交付物
        </Button>
      </div>
      {md ? <pre className="report-pre">{md}</pre> : <EmptyState title="还没有报告" hint="点“生成报告”汇总当前项目。" />}
    </section>
  )
}
