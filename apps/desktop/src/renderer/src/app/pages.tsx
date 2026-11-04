import { useEffect, useState } from 'react'
import { EmptyState } from '../ui/states'
import { AUDIO_RULES } from '../ui/roleRules'

const NEED_KEYS: { id: string; label: string; where: string }[] = [
  { id: 'openai', label: 'LLM / VLM 密钥', where: '设置 → LLM（OpenAI 兼容，opencode go / 智谱 / 通义均可）' },
  { id: 'runninghub', label: 'RunningHub 密钥', where: '设置 → RunningHub（视频生成）' },
  { id: 'agnes', label: 'Agnes 密钥', where: '设置 → Agnes（图片生成）' }
]

export function PlaceholderPage({ title, hint }: { title: string; hint: string }): React.JSX.Element {
  return (
    <section className="panel">
      <h2>{title}</h2>
      <EmptyState title="该模块尚未接入" hint={hint} />
    </section>
  )
}

export function HomePage({ version }: { version: string }): React.JSX.Element {
  const [present, setPresent] = useState<string[]>([])
  const [diag, setDiag] = useState<{ okCount: number; failCount: number } | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      const keys = await window.dc.settings.listKeys()
      if (alive && keys.ok) setPresent(keys.data.map((k) => k.provider))
      const d = await window.dc.diagnostics.run({})
      if (alive && d.ok) setDiag({ okCount: d.data.okCount, failCount: d.data.failCount })
    })()
    return () => {
      alive = false
    }
  }, [])

  const missing = NEED_KEYS.filter((k) => !present.includes(k.id))

  return (
    <section className="panel">
      <h1>导演台</h1>
      <p className="subtitle">AI 短剧本地生产操作系统</p>

      {missing.length > 0 ? (
        <div className="notice notice-warn">
          <strong>还差 {missing.length} 个密钥才能出片</strong>
          <ul>
            {missing.map((m) => (
              <li key={m.id}>
                {m.label} —— {m.where}
              </li>
            ))}
          </ul>
          <a className="link" href="#/settings">
            去设置页填写
          </a>
        </div>
      ) : (
        <div className="notice notice-ok">
          <strong>密钥已就绪</strong>
          <span>可以开始建项目、导剧本了。</span>
        </div>
      )}

      {diag && diag.failCount > 0 ? (
        <p className="hint">
          环境自检有 {diag.failCount} 项未通过（{diag.okCount} 项通过），
          <a className="link" href="#/diagnostics">
            去看看缺什么
          </a>
          。
        </p>
      ) : null}

      <dl className="meta">
        <dt>版本</dt>
        <dd>{version}</dd>
        <dt>工单进度</dt>
        <dd>53 / 53 已开工（001–053）</dd>
        <dt>验收</dt>
        <dd>21 通过 / 0 部分 / 0 未通过</dd>
        <dt>真实链路</dt>
        <dd>LLM、生图、视频、音频参考、ASR、OCR、人脸、VLM 均已真机跑通</dd>
      </dl>

      <h3>第一次使用，按这个顺序走</h3>
      <ol className="steps">
        <li>
          <strong>填密钥</strong>：设置页填 LLM / RunningHub / Agnes；填完点「测试」。
        </li>
        <li>
          <strong>建项目</strong>：项目管理 → 新建，选画幅与 FPS，目录会自带 Git 版本管理。
        </li>
        <li>
          <strong>导剧本</strong>：剧本页导入 txt / md / docx，抽取人物与台词，核对后保存。
        </li>
        <li>
          <strong>分镜与提示词</strong>：分镜页生成 15s 分段，提示词页逐段生成并确认。
        </li>
        <li>
          <strong>资产与音色</strong>：角色库或资产页绑参考图；音色页统一绑 10s 样本（主角/配角都是 10s）。
        </li>
        <li>
          <strong>生成与审批</strong>：生成页拉取 RunningHub 工作流 → 批量出片 → 审批页过片。
        </li>
        <li>
          <strong>交付</strong>：报告页生成生产报告，导出成片清单、时间码表、配音脚本。
        </li>
      </ol>

      <p className="hint">音频按同框人数分配：{AUDIO_RULES.join('')}</p>
    </section>
  )
}
