import { useState } from 'react'
import type { Project } from '@dc/contracts'
import { Button, Input } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'

interface Turn {
  role: 'user' | 'assistant'
  content: string
}

interface Proposal {
  tool: string
  args: Record<string, unknown>
  reason: string
}

export function AssistantPage({ project }: { project: Project | null }): React.JSX.Element {
  const [turns, setTurns] = useState<Turn[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [proposal, setProposal] = useState<Proposal | null>(null)

  if (!project) return <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />

  const send = async (): Promise<void> => {
    const text = draft.trim()
    if (!text) return
    setBusy(true)
    setTurns((prev) => [...prev, { role: 'user', content: text }])
    setDraft('')
    const r = await window.dc.agent.chat({ projectPath: project.path, message: text })
    setBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      setTurns((prev) => [...prev, { role: 'assistant', content: `出错了：${r.error.message}` }])
      return
    }
    setTurns((prev) => [...prev, { role: 'assistant', content: r.data.reply }])
    setProposal(r.data.proposal)
  }

  const execute = async (): Promise<void> => {
    if (!proposal) return
    setBusy(true)
    const r = await window.dc.agent.execute({ projectPath: project.path, tool: proposal.tool, args: proposal.args })
    setBusy(false)
    if (!r.ok) toast.error(`${r.error.code}: ${r.error.message}`)
    else {
      toast.ok(r.data.summary)
      setTurns((prev) => [...prev, { role: 'assistant', content: `已执行：${r.data.summary}` }])
    }
    setProposal(null)
  }

  return (
    <section className="panel">
      <h2>AI 助手（半自动）</h2>
      <p className="subtitle">
        助手只提议一步；写操作必须你点「执行这一步」。花钱的生图/视频请到对应页面操作。
      </p>

      <div className="chat-list">
        {turns.length === 0 ? (
          <EmptyState
            title="可以这样问"
            hint="例：现在项目到哪一步了？ / 帮我抽取剧本结构 / 生成分镜 / 把第 3 段提示词改得更克制"
          />
        ) : (
          turns.map((t, i) => (
            <div key={i} className={t.role === 'user' ? 'chat-bubble user' : 'chat-bubble assistant'}>
              {t.content}
            </div>
          ))
        )}
      </div>

      {proposal ? (
        <div className="notice notice-warn">
          <strong>建议执行：{proposal.tool}</strong>
          <span>{proposal.reason}</span>
          <code className="muted">{JSON.stringify(proposal.args)}</code>
          <div className="row">
            <Button type="button" onClick={() => void execute()} disabled={busy}>
              执行这一步
            </Button>
            <Button type="button" variant="ghost" onClick={() => setProposal(null)} disabled={busy}>
              不执行
            </Button>
          </div>
        </div>
      ) : null}

      <div className="row">
        <Input
          placeholder="给助手下指令…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void send()
          }}
          style={{ flex: 1 }}
        />
        <Button type="button" onClick={() => void send()} disabled={busy || !draft.trim()}>
          {busy ? '处理中…' : '发送'}
        </Button>
      </div>
    </section>
  )
}
