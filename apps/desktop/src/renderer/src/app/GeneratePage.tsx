import { useEffect, useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { VideoPreview } from '../ui/VideoPreview'
import { describeError, failureReason } from '../ui/errors'
import { toast } from '../ui/feedback'

interface GenTask {
  id: string
  segmentNo: number
  version: number
  state: string
  provider: string
  errorCode: string | null
  /** 平台原始报错：主进程写在 generation.error_message 上 */
  errorMessage?: string | null
  file: string | null
}

const STATE_LABEL: Record<string, string> = {
  queued: '排队中',
  running: '生成中',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消'
}

function stateTone(state: string): string {
  if (state === 'done') return 'tag-ok'
  if (state === 'failed' || state === 'cancelled') return 'tag-danger'
  if (state === 'running' || state === 'queued') return 'tag-warn'
  return ''
}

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
  const [graphFile, setGraphFile] = useState('')
  const [busy, setBusy] = useState(false)
  const [tasks, setTasks] = useState<GenTask[]>([])
  const [segNo, setSegNo] = useState('1')
  const [from, setFrom] = useState('1')
  const [to, setTo] = useState('1')
  const [cost, setCost] = useState<{
    totals: Record<string, number>
    perTaskEstimate: number
    budget: number
    exceeded: boolean
    tasks: number
  } | null>(null)
  const [perTask, setPerTask] = useState('0')
  const [budget, setBudget] = useState('0')
  const [preflight, setPreflight] = useState<{
    issues: { level: string; code: string; message: string }[]
    errors: number
    warnings: number
    canProceed: boolean
  } | null>(null)
  const [dashboard, setDashboard] = useState<{
    totals: Record<string, number>
    byProvider: { provider: string; amount: number; tasks: number }[]
    topSegments: { no: number; amount: number }[]
  } | null>(null)
  const [ocrJson, setOcrJson] = useState('')
  const [ocrResult, setOcrResult] = useState<{ subtitleCount: number; overlayCount: number } | null>(null)
  const [faceJson, setFaceJson] = useState('')
  const [faceResult, setFaceResult] = useState<{ checked: number; flagged: number; issues: { message: string }[] } | null>(null)
  const [audits, setAudits] = useState<{ id: string; at: string; action: string; target: string | null }[]>([])
  const [batches, setBatches] = useState<
    { id: string; state: string; from: number; to: number; progress: Record<string, number> }[]
  >([])

  const load = async (): Promise<void> => {
    if (!project) return
    const [r, t] = await Promise.all([
      window.dc.workflow.list({ projectPath: project.path }),
      window.dc.generation.list({ projectPath: project.path })
    ])
    if (r.ok) setProfiles(r.data)
    // generation.list 实际返回带 errorMessage 的任务行，共享声明里只列了 errorCode
    if (t.ok) setTasks(t.data as unknown as GenTask[])
    const b = await window.dc.batch.list({ projectPath: project.path })
    if (b.ok) setBatches(b.data)
    const a = await window.dc.audit.list({ projectPath: project.path, limit: 50 })
    if (a.ok) setAudits(a.data)
    const d = await window.dc.cost.dashboard({ projectPath: project.path, topN: 5 })
    if (d.ok) setDashboard(d.data)
    const c = await window.dc.cost.summary({ projectPath: project.path })
    if (c.ok) {
      setCost(c.data)
      setPerTask(String(c.data.perTaskEstimate))
      setBudget(String(c.data.budget))
    }
  }

  const saveCost = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.cost.setEstimate({
      projectPath: project.path,
      perTask: Number(perTask),
      budget: Number(budget)
    })
    if (r.ok) {
      setCost(r.data)
      toast.ok('成本设置已保存')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const faceCheck = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.qc.faceCheck({ projectPath: project.path, json: faceJson })
    if (r.ok) {
      setFaceResult(r.data)
      toast.ok(`人脸检查：${r.data.checked} 个样本，${r.data.flagged} 段可疑`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const ocrCheck = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.qc.ocrCheck({ projectPath: project.path, json: ocrJson })
    if (r.ok) {
      setOcrResult({ subtitleCount: r.data.subtitleCount, overlayCount: r.data.overlayCount })
      toast.ok(`字幕 ${r.data.subtitleCount} / 画面文字 ${r.data.overlayCount}`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const recover = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.generation.recover({ projectPath: project.path })
    if (r.ok) {
      toast.ok(`已回收 ${r.data.interrupted} 个中断任务`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const runPreflight = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.preflight.check({
      projectPath: project.path,
      segmentFrom: Number(from),
      segmentTo: Number(to),
      ...(profiles[0] ? { profileId: profiles[0].id } : {})
    })
    if (r.ok) {
      setPreflight(r.data)
      toast.ok(`预检：${r.data.errors} error / ${r.data.warnings} warn`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const createBatch = async (): Promise<void> => {
    if (!project) return
    const r = await window.dc.batch.create({
      projectPath: project.path,
      segmentFrom: Number(from),
      segmentTo: Number(to),
      ...(profiles[0] ? { profileId: profiles[0].id } : {})
    })
    if (r.ok) {
      toast.ok(`批次已创建：${r.data.taskIds.length} 个任务`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const toggleBatch = async (b: { id: string; state: string }): Promise<void> => {
    if (!project) return
    const fn = b.state === 'paused' ? window.dc.batch.resume : window.dc.batch.pause
    const r = await fn({ projectPath: project.path, id: b.id })
    if (r.ok) void load()
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const enqueue = async (): Promise<void> => {
    if (!project) return
    const list = await window.dc.prompt.list({ projectPath: project.path })
    const seg = list.ok ? list.data.find((x) => x.no === Number(segNo)) : undefined
    if (!seg?.text) {
      toast.error('该段还没有提示词，先到提示词页渲染')
      return
    }
    const r = await window.dc.generation.start({
      projectPath: project.path,
      segmentNo: Number(segNo),
      prompt: seg.text,
      profileId: profiles[0]?.id
    })
    if (r.ok) {
      toast.ok('已加入队列')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const runQueue = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.generation.run({ projectPath: project.path })
    setBusy(false)
    if (r.ok) {
      toast.ok(`队列执行：${r.data.processed} 个，失败 ${r.data.failed}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const rerun = async (id: string): Promise<void> => {
    if (!project) return
    const r = await window.dc.generation.rerun({ projectPath: project.path, id })
    if (r.ok) {
      toast.ok(`已创建重跑 v${r.data.version}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const openFile = async (file: string): Promise<void> => {
    if (!project) return
    const r = await window.dc.generation.openPath({ projectPath: project.path, relPath: file })
    if (!r.ok) toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const cancel = async (id: string): Promise<void> => {
    if (!project) return
    const r = await window.dc.generation.cancel({ projectPath: project.path, id })
    if (r.ok) void load()
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const retry = async (id: string): Promise<void> => {
    if (!project) return
    const r = await window.dc.generation.retry({ projectPath: project.path, id })
    if (r.ok) void load()
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  useEffect(() => {
    void load()
  }, [project?.path])

  const addRemote = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.workflow.importRemote({
      projectPath: project.path,
      name: name.trim() || 'H3 工作流',
      workflowId: workflowId.trim()
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已从 RunningHub 拉取：文本 ${r.data.summary.text} / 图 ${r.data.summary.image} / 音 ${r.data.summary.audio}`)
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const addFromFile = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.workflow.importPath({
      projectPath: project.path,
      name: name.trim() || 'H3 工作流',
      workflowId: workflowId.trim(),
      filePath: graphFile.trim()
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已导入：文本 ${r.data.summary.text} / 图 ${r.data.summary.image} / 音 ${r.data.summary.audio}`)
      setGraphFile('')
      void load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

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

  const doneTasks = tasks.filter((t) => t.state === 'done' && t.file)
  const failedTasks = tasks.filter((t) => t.state === 'failed' || t.state === 'cancelled')
  const pendingCount = tasks.length - doneTasks.length - failedTasks.length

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
        <Input
          placeholder="或填工作流 JSON 文件绝对路径（支持 ComfyUI UI/API 两种格式）"
          value={graphFile}
          onChange={(e) => setGraphFile(e.target.value)}
          style={{ minWidth: 360 }}
        />
        <Button type="button" variant="ghost" onClick={() => void addFromFile()} disabled={busy || !graphFile.trim()}>
          从文件导入
        </Button>
      </div>
      <div className="row">
        <Button type="button" onClick={() => void add()} disabled={busy || !graphJson.trim()}>
          导入档案
        </Button>
        <Button type="button" variant="ghost" onClick={() => void addRemote()} disabled={busy || !workflowId.trim()}>
          从 RunningHub 拉取 JSON
        </Button>
      </div>

      <h3 className="subtitle">成片预览</h3>
      {tasks.length === 0 ? (
        <EmptyState
          title="还没有生成任务"
          hint="先导入一个工作流档案，再到下方「生成队列」按段加入队列；跑完后成片会出现在这里。"
        />
      ) : doneTasks.length === 0 ? (
        <EmptyState
          title="暂无成功成片"
          hint={`当前 ${tasks.length} 个任务：失败 ${failedTasks.length} 个，排队或生成中 ${pendingCount} 个；失败原因见下方「失败任务」。`}
        />
      ) : (
        <>
          <div className="video-grid">
            {doneTasks.slice(0, 12).map((t) => (
              <div key={t.id} className="video-card">
                <VideoPreview file={t.file} />
                <div className="meta">
                  <span>
                    段 {t.segmentNo} · v{t.version}
                  </span>
                  <span className={`tag ${stateTone(t.state)}`.trim()}>{STATE_LABEL[t.state] ?? t.state}</span>
                </div>
                <div className="row row-tight">
                  <Button type="button" variant="ghost" onClick={() => void openFile(t.file!)}>
                    打开文件
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => void rerun(t.id)}>
                    再出一版
                  </Button>
                </div>
              </div>
            ))}
          </div>
          {doneTasks.length > 12 ? <p className="hint">只显示前 12 条成片，完整列表见下方「生成队列」。</p> : null}
        </>
      )}

      <h3 className="subtitle">失败任务</h3>
      {tasks.length === 0 ? (
        <p className="muted">还没有任务；出片失败后，真实原因会列在这里。</p>
      ) : failedTasks.length === 0 ? (
        <p className="muted">没有失败任务。</p>
      ) : (
        <ul className="issue-list">
          {failedTasks.map((t) => {
            const e = describeError(t.errorCode, t.errorMessage)
            return (
              <li key={t.id} className={`issue-${e.tone}`}>
                <strong>
                  段 {t.segmentNo} · v{t.version}
                </strong>
                <span className="muted">
                  {' '}
                  — {e.label}（{e.code}）
                </span>
                <div>{failureReason(t.errorCode, t.errorMessage)}</div>
                <div className="muted small">{e.hint}</div>
                <div className="row row-tight">
                  <Button type="button" variant="ghost" onClick={() => void retry(t.id)}>
                    重试
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => void rerun(t.id)}>
                    重跑新版本
                  </Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      <h3 className="subtitle">字幕/文字检测（OCR 结果 JSON）</h3>
      <textarea
        className="prompt-editor"
        rows={4}
        placeholder='{"frames":[{"width":1920,"height":1080,"time":1,"boxes":[{"text":"字幕","x":0,"y":1000,"width":300,"height":60}]}]}'
        value={ocrJson}
        onChange={(e) => setOcrJson(e.target.value)}
      />
      <div className="row">
        <Button type="button" onClick={() => void ocrCheck()} disabled={busy || !ocrJson.trim()}>
          检测
        </Button>
        {ocrResult ? (
          <span className="muted">
            字幕 {ocrResult.subtitleCount} / 画面文字 {ocrResult.overlayCount}
          </span>
        ) : null}
      </div>

      <h3 className="subtitle">人脸一致性（references/samples JSON）</h3>
      <textarea
        className="prompt-editor"
        rows={4}
        placeholder='{"references":[{"character":"小明","embedding":[1,0,0]}],"samples":[{"segmentNo":1,"character":"小明","embedding":[0.9,0.1,0]}]}'
        value={faceJson}
        onChange={(e) => setFaceJson(e.target.value)}
      />
      <div className="row">
        <Button type="button" onClick={() => void faceCheck()} disabled={busy || !faceJson.trim()}>
          检查
        </Button>
        {faceResult ? (
          <span className="muted">
            样本 {faceResult.checked} / 可疑 {faceResult.flagged} 段
          </span>
        ) : null}
      </div>
      {faceResult?.issues.length ? (
        <ul className="issue-list">
          {faceResult.issues.slice(0, 5).map((i, k) => (
            <li key={k} className="issue-warn">
              {i.message}
            </li>
          ))}
        </ul>
      ) : null}

      <h3 className="subtitle">审计日志</h3>
      {audits.length === 0 ? (
        <p className="muted">暂无记录。</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>时间</th>
              <th>动作</th>
              <th>对象</th>
            </tr>
          </thead>
          <tbody>
            {audits.map((a) => (
              <tr key={a.id}>
                <td className="muted">{a.at.slice(0, 19).replace('T', ' ')}</td>
                <td>{a.action}</td>
                <td className="muted">{a.target ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3 className="subtitle">成本</h3>
      <div className="row">
        <span className="muted">已完成 {cost?.tasks ?? 0} 个任务</span>
        {Object.entries(cost?.totals ?? {}).map(([unit, amount]) => (
          <span key={unit}>
            {unit}: {amount}
          </span>
        ))}
        <Input value={perTask} onChange={(e) => setPerTask(e.target.value)} style={{ maxWidth: 90 }} placeholder="单任务预估" />
        <Input value={budget} onChange={(e) => setBudget(e.target.value)} style={{ maxWidth: 90 }} placeholder="预算上限" />
        <Button type="button" variant="ghost" onClick={() => void saveCost()}>
          保存
        </Button>
      </div>
      {cost?.exceeded ? <p className="issue-warn">已超出预算上限，请检查批次成本。</p> : null}
      {dashboard && dashboard.byProvider.length > 0 ? (
        <div className="extract-grid">
          <div className="panel-inner">
            <h3>按供应商</h3>
            <ul>
              {dashboard.byProvider.map((p) => (
                <li key={p.provider}>
                  {p.provider}：{p.amount}（{p.tasks} 任务）
                </li>
              ))}
            </ul>
          </div>
          <div className="panel-inner">
            <h3>最贵段 Top {dashboard.topSegments.length}</h3>
            <ul>
              {dashboard.topSegments.map((s) => (
                <li key={s.no}>
                  第 {s.no} 段：{s.amount}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}

      <h3 className="subtitle">批次</h3>
      <div className="row">
        <Input value={from} onChange={(e) => setFrom(e.target.value)} style={{ maxWidth: 80 }} />
        <span className="muted">到</span>
        <Input value={to} onChange={(e) => setTo(e.target.value)} style={{ maxWidth: 80 }} />
        <Button type="button" variant="ghost" onClick={() => void runPreflight()} disabled={busy}>
          预检
        </Button>
        <Button type="button" onClick={() => void createBatch()} disabled={busy || (preflight ? !preflight.canProceed : false)}>
          创建批次
        </Button>
        <span className="muted">按段范围批量入队（需要该段已有提示词）。</span>
      </div>
      {preflight ? (
        <div className="panel-inner">
          <h3>
            预检结果：{preflight.errors} error / {preflight.warnings} warn {preflight.canProceed ? '（可继续）' : '（有阻断项）'}
          </h3>
          <ul className="issue-list">
            {preflight.issues.map((i, k) => (
              <li key={k} className={`issue-${i.level}`}>
                [{i.level}] {i.code} — {i.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {batches.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>范围</th>
              <th>状态</th>
              <th>进度</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {batches.map((b) => (
              <tr key={b.id}>
                <td>
                  {b.from}–{b.to}
                </td>
                <td>{b.state}</td>
                <td className="muted">
                  完成 {b.progress.done ?? 0}/{b.progress.total ?? 0}，失败 {b.progress.failed ?? 0}
                </td>
                <td>
                  <Button type="button" variant="ghost" onClick={() => void toggleBatch(b)}>
                    {b.state === 'paused' ? '继续' : '暂停'}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <h3 className="subtitle">生成队列</h3>
      <div className="row">
        <Input value={segNo} onChange={(e) => setSegNo(e.target.value)} style={{ maxWidth: 90 }} />
        <Button type="button" onClick={() => void enqueue()} disabled={busy}>
          按段加入队列
        </Button>
        <Button type="button" onClick={() => void runQueue()} disabled={busy || tasks.length === 0}>
          运行队列
        </Button>
        <Button type="button" variant="ghost" onClick={() => void recover()} disabled={busy}>
          恢复中断任务
        </Button>
        <span className="muted">需要设置页填 RunningHub Key；无 Key 会明确报错。</span>
      </div>
      {tasks.length === 0 ? (
        <p className="muted">队列为空：按段加入队列后会出现在这里。</p>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>段</th>
              <th>版本</th>
              <th>状态</th>
              <th>错误</th>
              <th>文件</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id}>
                <td>{t.segmentNo}</td>
                <td>v{t.version}</td>
                <td>
                  <span className={`tag ${stateTone(t.state)}`.trim()}>{STATE_LABEL[t.state] ?? t.state}</span>
                </td>
                <td className="muted" title={t.errorMessage ?? ''}>
                  {t.errorCode ? `${t.errorCode} · ${describeError(t.errorCode).label}` : '—'}
                </td>
                <td className="muted">{t.file ?? '—'}</td>
                <td>
                  {t.state === 'queued' || t.state === 'running' ? (
                    <Button type="button" variant="ghost" onClick={() => void cancel(t.id)}>
                      取消
                    </Button>
                  ) : t.state === 'failed' || t.state === 'cancelled' ? (
                    <Button type="button" variant="ghost" onClick={() => void retry(t.id)}>
                      重试
                    </Button>
                  ) : null}
                  {t.file ? (
                    <Button type="button" variant="ghost" onClick={() => void openFile(t.file!)}>
                      打开
                    </Button>
                  ) : null}
                  <Button type="button" variant="ghost" onClick={() => void rerun(t.id)}>
                    重跑
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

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
