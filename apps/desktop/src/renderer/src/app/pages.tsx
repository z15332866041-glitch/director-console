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
      <p className="subtitle">AI 短剧本地生产操作系统 · 骨架阶段</p>
      <dl className="meta">
        <dt>版本</dt>
        <dd>{version}</dd>
        <dt>当前进度</dt>
        <dd>M0 底座收尾（007 UI 基座）</dd>
        <dt>下一步</dt>
        <dd>008 剧本导入 / 009 docx·pdf</dd>
      </dl>
      <p className="hint">
        建议顺序：项目 → 剧本 → 分镜 → 提示词 → 资产 → 生成 → 审批 → 报告。左侧导航在模块接入前为占位。
      </p>
    </section>
  )
}
