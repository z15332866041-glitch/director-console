import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { mediaUrl } from '../ui/media'
import { toast } from '../ui/feedback'

interface Asset {
  id: string
  kind: string
  name: string
  status: string
  images: { path: string; sha256: string; bytes: number }[]
}

export function AssetsPage({ project }: { project: Project | null }): React.JSX.Element {
  const [assets, setAssets] = useState<Asset[]>([])
  const [gaps, setGaps] = useState<{ segmentNo: number; reason: string }[]>([])
  const [kind, setKind] = useState('character')
  const [name, setName] = useState('')
  const [segmentNo, setSegmentNo] = useState('1')
  const [selected, setSelected] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [genSegment, setGenSegment] = useState('1')
  const [lastGen, setLastGen] = useState<{ path: string; references: number } | null>(null)
  const [manifest, setManifest] = useState<{ refs: { order: number; name: string; exists: boolean }[]; warnings: string[] } | null>(null)
  const [issues, setIssues] = useState<{ level: string; code: string; message: string }[] | null>(null)

  const load = async (): Promise<void> => {
    if (!project) return
    const [a, g] = await Promise.all([
      window.dc.asset.list({ projectPath: project.path }),
      window.dc.asset.gap({ projectPath: project.path })
    ])
    if (a.ok) setAssets(a.data)
    if (g.ok) setGaps(g.data)
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const add = async (): Promise<void> => {
    if (!project) return
    if (!name.trim()) {
      toast.warn('先填资产名')
      return
    }
    setBusy(true)
    const r = await window.dc.asset.upsert({ projectPath: project.path, kind, name: name.trim() })
    setBusy(false)
    if (r.ok) {
      toast.ok('已添加资产')
      setName('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const showManifest = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.asset.manifest({ projectPath: project.path, segmentNo: Number(segmentNo) })
    if (r.ok) setManifest(r.data)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const checkConsistency = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.asset.consistency({ projectPath: project.path })
    if (r.ok) setIssues(r.data.issues)
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generate = async (): Promise<void> => {
    if (!project) return
    if (!prompt.trim()) {
      toast.warn('先填生图提示词')
      return
    }
    setBusy(true)
    const r = await window.dc.asset.generate({
      projectPath: project.path,
      prompt: prompt.trim(),
      segmentNo: Number(genSegment) || undefined
    })
    setBusy(false)
    if (r.ok) {
      setLastGen({ path: r.data.path, references: r.data.references })
      toast.ok(`已生成：${r.data.path}（参考 ${r.data.references}）`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const bind = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.asset.bind({
      projectPath: project.path,
      segmentNo: Number(segmentNo),
      assetIds: selected
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已绑定第 ${segmentNo} 段 ${selected.length} 个参考`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>资产</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  return (
    <section className="panel">
      <h2>资产</h2>
      <p className="subtitle">角色/场景/道具参考图；绑定到段后按上传顺序成为 @图片1、@图片2…</p>

      <div className="row">
        <Select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="character">角色</option>
          <option value="scene">场景</option>
          <option value="prop">道具</option>
        </Select>
        <Input placeholder="资产名（与剧本一致）" value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="button" onClick={() => void add()} disabled={busy}>
          选图并添加
        </Button>
      </div>

      {assets.length === 0 ? (
        <EmptyState title="还没有资产" hint="先添加角色/场景参考图，再绑定到分镜段。" />
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>类型</th>
              <th>名称</th>
              <th>状态</th>
              <th>图</th>
            </tr>
          </thead>
          <tbody>
            {assets.map((a) => (
              <tr key={a.id}>
                <td>{a.kind}</td>
                <td>{a.name}</td>
                <td>{a.status}</td>
                <td>
                  <div className="thumb-row">
                    {(a.images ?? []).slice(0, 6).map((img) => (
                      <img key={img.sha256} className="thumb" src={mediaUrl(img.path)} alt={a.name} title={img.path} />
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 className="subtitle">绑定参考图</h3>
      <div className="row">
        <Input value={segmentNo} onChange={(e) => setSegmentNo(e.target.value)} style={{ maxWidth: 90 }} />
        <Select
          multiple
          value={selected}
          onChange={(e) => setSelected(Array.from(e.target.selectedOptions).map((o) => o.value))}
          style={{ minWidth: 260, minHeight: 80 }}
        >
          {assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}（{a.kind}）
            </option>
          ))}
        </Select>
        <Button type="button" onClick={() => void bind()} disabled={busy || selected.length === 0}>
          绑定到段
        </Button>
        <Button type="button" variant="ghost" onClick={() => void showManifest()}>
          查看参考清单
        </Button>
        <Button type="button" variant="ghost" onClick={() => void checkConsistency()}>
          一致性检查
        </Button>
      </div>

      {manifest ? (
        <div className="panel-inner">
          <h3>第 {segmentNo} 段参考清单</h3>
          <ul>
            {manifest.refs.map((r) => (
              <li key={r.order} className={r.exists ? '' : 'issue-warn'}>
                @图片{r.order} — {r.name} {r.exists ? '' : '（缺图）'}
              </li>
            ))}
          </ul>
          {manifest.warnings.map((w) => (
            <p key={w} className="issue-warn">
              {w}
            </p>
          ))}
        </div>
      ) : null}

      {issues ? (
        <div className="panel-inner">
          <h3>资产一致性</h3>
          {issues.length === 0 ? (
            <p className="muted">角色/场景都有对应资产。</p>
          ) : (
            <ul className="issue-list">
              {issues.map((i, k) => (
                <li key={k} className={`issue-${i.level}`}>
                  [{i.level}] {i.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      <h3 className="subtitle">生成参考图</h3>
      <div className="row">
        <Input value={genSegment} onChange={(e) => setGenSegment(e.target.value)} style={{ maxWidth: 90 }} />
        <Input placeholder="生图提示词（含 @图片1 等）" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        <Button type="button" onClick={() => void generate()} disabled={busy}>
          生成
        </Button>
      </div>
      {lastGen ? (
        <p className="muted">
          最近生成：{lastGen.path}（参考 {lastGen.references} 张）
        </p>
      ) : null}

      {gaps.length ? (
        <div className="panel-inner">
          <h3>缺参考图的段（{gaps.length}）</h3>
          <ul className="issue-list">
            {gaps.map((g, i) => (
              <li key={i} className="issue-warn">
                第 {g.segmentNo} 段：{g.reason}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="muted">所有段都已绑定参考图。</p>
      )}
    </section>
  )
}
