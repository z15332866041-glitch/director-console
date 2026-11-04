import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { confirmDialog, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import { AUDIO_RULES, IMPORTANCE_LABEL, IMPORTANCE_OPTIONS, audioBudgetOf, suggestedSampleSec } from '../ui/roleRules'

interface Row {
  id: string
  name: string
  importance: 'lead' | 'support' | 'npc'
  stats: { segments: number; shots: number; lines: number }
  samples: { id: string; path: string; durationSec: number; isLead: boolean }[]
}

interface AssetImage {
  path: string
  sha256: string
  bytes: number
}

interface Asset {
  id: string
  kind: string
  name: string
  status: string
  images: AssetImage[]
}

interface SegCast {
  no: number
  assetIds: string[]
}

export function CharacterPage({ project }: { project: Project | null }): React.JSX.Element {
  const [rows, setRows] = useState<Row[]>([])
  const [assets, setAssets] = useState<Asset[]>([])
  const [segCast, setSegCast] = useState<SegCast[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [path, setPath] = useState('')
  const [duration, setDuration] = useState('10')
  const [target, setTarget] = useState<string | null>(null)

  /** 各段已绑定的资产：既用于显示“被多少段引用”，也用于解绑时重写 cast。 */
  const loadSegCast = async (projectPath: string): Promise<SegCast[]> => {
    const sb = await window.dc.storyboard.get({ projectPath })
    if (!sb.ok) return []
    const nos = (sb.data.segments as { no: number }[]).map((s) => s.no)
    const manifests = await Promise.all(nos.map((no) => window.dc.asset.manifest({ projectPath, segmentNo: no })))
    const out: SegCast[] = []
    manifests.forEach((m, i) => {
      const no = nos[i]
      if (!m.ok || no === undefined) return
      const refs = m.data.refs as unknown as { order: number; assetId: string }[]
      out.push({ no, assetIds: refs.map((r) => r.assetId) })
    })
    return out
  }

  const load = async (): Promise<void> => {
    if (!project) return
    const [c, a] = await Promise.all([
      window.dc.character.list({ projectPath: project.path }),
      window.dc.asset.list({ projectPath: project.path })
    ])
    if (c.ok) setRows(c.data as Row[])
    else toast.error(`${c.error.code}: ${c.error.message}`)
    if (a.ok) setAssets(a.data)
    setSegCast(await loadSegCast(project.path))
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
    if (r.ok) {
      toast.ok(`${row.name} → ${IMPORTANCE_LABEL[importance]}（${audioBudgetOf(importance)}）；重新计算音频分配后生效`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const assetOf = (character: string): Asset | undefined => assets.find((a) => a.kind === 'character' && a.name === character)

  const segsOf = (assetId: string | undefined): number[] =>
    assetId ? segCast.filter((s) => s.assetIds.includes(assetId)).map((s) => s.no) : []

  const bindRef = async (row: Row): Promise<void> => {
    setBusy(true)
    // 复用 asset.upsert：主进程弹选图框，图落到 资产/character/角色名-<sha8>.png
    const r = await window.dc.asset.upsert({ projectPath: project.path, kind: 'character', name: row.name })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已为「${row.name}」绑定参考图`)
      void load()
    } else if (r.error.code === 'VALIDATION' && r.error.message.includes('未选择图片')) {
      toast.warn('已取消选图')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const unbindRefs = async (row: Row, asset: Asset | undefined, segs: number[]): Promise<void> => {
    if (!asset || segs.length === 0) return
    const ok = await confirmDialog(
      '解绑参考图',
      `把「${row.name}」的参考图从 ${segs.length} 个段（第 ${segs.join('、')} 段）解绑？角色资产与已选图片仍留在「资产」页，不会被删除。`
    )
    if (!ok) return
    setBusy(true)
    let failed = 0
    for (const no of segs) {
      const current = segCast.find((s) => s.no === no)
      const next = (current?.assetIds ?? []).filter((id) => id !== asset.id)
      const r = await window.dc.asset.bind({ projectPath: project.path, segmentNo: no, assetIds: next })
      if (!r.ok) failed++
    }
    setBusy(false)
    if (failed > 0) toast.error(`${failed} 个段解绑失败，刷新后重试`)
    else toast.ok(`已从 ${segs.length} 个段解绑「${row.name}」的参考图`)
    void load()
  }

  const startVoice = (row: Row): void => {
    setTarget(row.name)
    setDuration(String(suggestedSampleSec(row.importance)))
    setPath('')
  }

  const upload = async (): Promise<void> => {
    if (!target || !path.trim()) {
      toast.warn('先点某个角色的「上传音色」，并填音频绝对路径')
      return
    }
    const row = rows.find((x) => x.name === target)
    setBusy(true)
    const r = await window.dc.voice.add({
      projectPath: project.path,
      character: target,
      sourcePath: path.trim(),
      durationSec: Number(duration) || 10,
      isLead: row?.importance === 'lead'
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已绑定 ${target} 的音色`)
      setPath('')
      setTarget(null)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const targetRow = target ? rows.find((r) => r.name === target) : undefined

  return (
    <section className="panel">
      <h2>角色库</h2>
      <p className="subtitle">
        每个角色维护一次：参考图、重要度、音色。重要度决定音频预算——{AUDIO_RULES.join('')}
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
              <th>重要度（音频预算）</th>
              <th>出场</th>
              <th>参考图 / 段引用</th>
              <th>音色</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const asset = assetOf(r.name)
              const images = asset?.images ?? []
              const refSegs = segsOf(asset?.id)
              return (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td>
                    <Select
                      value={r.importance}
                      onChange={(e) => void setImp(r, e.target.value as Row['importance'])}
                      aria-label={`${r.name} 的重要度`}
                    >
                      {IMPORTANCE_OPTIONS.map((k) => (
                        <option key={k} value={k}>
                          {IMPORTANCE_LABEL[k]}
                        </option>
                      ))}
                    </Select>
                    <div className="muted small">{audioBudgetOf(r.importance)}</div>
                  </td>
                  <td className="muted">
                    {r.stats.segments} 段 / {r.stats.shots} 镜 / {r.stats.lines} 句
                  </td>
                  <td>
                    {images.length === 0 ? (
                      <span className="muted">未绑定</span>
                    ) : (
                      <div className="ref-thumbs">
                        {images.slice(0, 4).map((img) => (
                          <img
                            key={img.sha256}
                            className="thumb thumb-sm"
                            src={mediaUrl(img.path)}
                            alt={`${r.name} 参考图`}
                            title={img.path}
                          />
                        ))}
                        {images.length > 4 ? <span className="muted small">+{images.length - 4}</span> : null}
                      </div>
                    )}
                    <div className="muted small">
                      共 {images.length} 张 · 被 {refSegs.length}/{segCast.length} 段引用
                    </div>
                  </td>
                  <td className="muted">
                    {r.samples.length === 0 ? (
                      '未绑定'
                    ) : (
                      <div className="ref-thumbs">
                        {r.samples.map((s) => (
                          <span key={s.id} className={`tag ${s.isLead ? 'tag-ok' : ''}`.trim()}>
                            {s.durationSec}s{s.isLead ? ' · 主角' : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>
                    <Button type="button" variant="ghost" onClick={() => void bindRef(r)} disabled={busy}>
                      绑定参考图
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => void unbindRefs(r, asset, refSegs)}
                      disabled={busy || !asset || refSegs.length === 0}
                      title={
                        refSegs.length === 0
                          ? '该角色还没有被任何段引用，先到「资产」页把角色绑到段'
                          : '从这些段解除该角色的参考图引用'
                      }
                    >
                      解绑
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => startVoice(r)}>
                      上传音色
                    </Button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}

      <p className="hint">
        「绑定参考图」把图追加到该角色的资产（同一角色可多张），生成时按上传顺序成为 @图片1、@图片2…，每段最多 9 张。
        「解绑」只解除段里的引用，图片本身仍保留在「资产」页。
      </p>

      {target ? (
        <div className="notice notice-warn">
          <strong>
            给「{target}」绑定音色
            {targetRow ? `（${IMPORTANCE_LABEL[targetRow.importance]}，建议 ${suggestedSampleSec(targetRow.importance)}s）` : ''}
          </strong>
          <div className="row">
            <Input
              placeholder="音频绝对路径（wav/mp3，建议 10s）"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              style={{ flex: 1 }}
            />
            <Input placeholder="时长秒" value={duration} onChange={(e) => setDuration(e.target.value)} style={{ width: 90 }} />
            <Button type="button" onClick={() => void upload()} disabled={busy || !path.trim()}>
              绑定
            </Button>
            <Button type="button" variant="ghost" onClick={() => setTarget(null)}>
              取消
            </Button>
          </div>
          <span className="hint">统一 10s：不足 10s 的样本会被视为“没有音色”，不参与分配。</span>
        </div>
      ) : null}
    </section>
  )
}
