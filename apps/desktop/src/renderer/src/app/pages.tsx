import { EmptyState } from '../ui/states'

export function PlaceholderPage({ title, hint }: { title: string; hint: string }): React.JSX.Element {
  return (
    <section className="panel">
      <h2>{title}</h2>
      <EmptyState title="该模块尚未接入" hint={hint} />
    </section>
  )
}

export function HomePage({ version }: { version: string }): React.JSX.Element {
  return (
    <section className="panel">
      <h1>导演台</h1>
      <p className="subtitle">AI 短剧本地生产操作系统</p>
      <dl className="meta">
        <dt>版本</dt>
        <dd>{version}</dd>
        <dt>工单进度</dt>
        <dd>53 / 53 已开工（001–053）</dd>
        <dt>验收</dt>
        <dd>21 通过 / 0 部分 / 0 未通过</dd>
        <dt>真实链路</dt>
        <dd>LLM、生图、视频、音频参考、ASR 均已真机跑通</dd>
      </dl>
      <p className="hint">
        建议顺序：项目 → 剧本 → 分镜 → 提示词 → 资产 → 音色 → 生成 → 审批 → 报告。首次使用请到「设置」填 Key，
        「自检」页可检查环境。
      </p>
    </section>
  )
}
