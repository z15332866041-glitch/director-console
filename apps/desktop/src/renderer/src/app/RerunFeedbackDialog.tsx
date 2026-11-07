import { useEffect, useMemo, useState } from 'react'
import { formatRerunIssue, RERUN_ISSUES } from '@dc/contracts'
import { Button, Select } from '../ui/primitives'
import { Modal, toast } from '../ui/feedback'
import type { DiffRow } from './promptDiff'

/**
 * 重跑反馈对话框：任何「重跑/重新生成」入口都先收一次反馈并落库，
 * 供以后蒸馏武戏规则；AI 改提示词时只展示改动句的 diff，不展开全文。
 */

export interface RerunShotRef {
  no: number
  startSec: number
}

export interface RerunTarget {
  segmentNo: number
  shots: RerunShotRef[]
}

export interface RerunConfirmed {
  mode: 'ai' | 'direct'
  /** 重跑应使用的最新提示词（AI 改写后）；直接重抽为空，由调用方取当前提示词 */
  text: string
  feedbackId: string
  /** 原始反馈：直接重抽由调用方在重跑后自行落库（提示词页要先重渲染才知道新正文） */
  feedback: {
    no: number
    issue: string
    desired?: string
    shotNo?: number | null
    atSec?: number | null
  }
}

interface Preview {
  baseRev: number
  promptAfter: string
  rows: DiffRow[]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function RerunFeedbackDialog({
  open,
  target,
  projectPath,
  episodeId,
  onClose,
  onConfirmed
}: {
  open: boolean
  target: RerunTarget | null
  projectPath: string
  /** 多集之后段号只在集内唯一：反馈/重跑必须带集 */
  episodeId?: string
  onClose: () => void
  onConfirmed: (result: RerunConfirmed) => void | Promise<void>
}): React.JSX.Element {
  const [picked, setPicked] = useState<string[]>([])
  const [other, setOther] = useState('')
  const [desired, setDesired] = useState('')
  const [shotNo, setShotNo] = useState<number | null>(null)
  const [scope, setScope] = useState<'segment' | 'shot'>('shot')
  const [atSec, setAtSec] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState<'ai' | 'direct' | 'confirm' | null>(null)
  const [error, setError] = useState('')

  const shots = target?.shots ?? []
  const shot = shots.find((s) => s.no === shotNo) ?? shots[0] ?? null

  useEffect(() => {
    if (!open) return
    setPicked([])
    setOther('')
    setDesired('')
    setPreview(null)
    setError('')
    setBusy(null)
    const first = target?.shots?.[0]
    setScope('shot')
    setShotNo(first?.no ?? null)
    setAtSec(first ? first.startSec.toFixed(1) : '')
  }, [open, target?.segmentNo, target?.shots])

  const issue = useMemo(() => formatRerunIssue(picked, other), [picked, other])
  const canSubmit = issue.trim().length > 0

  const toggle = (chip: string): void => {
    setPicked((prev) => (prev.includes(chip) ? prev.filter((c) => c !== chip) : [...prev, chip]))
  }

  const payload = (): {
    projectPath: string
    episodeId?: string
    no: number
    issue: string
    desired?: string
    shotNo?: number | null
    atSec?: number | null
  } => ({
    projectPath,
    ...(episodeId ? { episodeId } : {}),
    no: target?.segmentNo ?? 0,
    issue,
    ...(desired.trim() ? { desired: desired.trim() } : {}),
    shotNo: scope === 'segment' ? null : (shot?.no ?? null),
    atSec: atSec.trim() === '' ? null : Number(atSec)
  })

  const runAi = async (): Promise<void> => {
    if (!target || !canSubmit) {
      toast.warn('先勾一个不满意项，或写清希望改成什么')
      return
    }
    setBusy('ai')
    setError('')
    const r = await window.dc.prompt.aiRerunPreview(payload())
    setBusy(null)
    if (!r.ok) {
      setError(`${r.error.code}: ${r.error.message}`)
      return
    }
    const data = r.data as {
      baseRev: number
      promptAfter: string
      changed: { type: 'same' | 'add' | 'del'; text: string }[]
    }
    const rows: DiffRow[] = data.changed
      .filter((l) => l.type !== 'same')
      .map((l) => ({ kind: l.type, text: l.text }))
    setPreview({ baseRev: data.baseRev, promptAfter: data.promptAfter, rows })
    if (rows.length === 0) toast.info('AI 认为不需要改提示词；可以直接重抽')
  }

  const confirmAi = async (): Promise<void> => {
    if (!target || !preview) return
    setBusy('confirm')
    setError('')
    const r = await window.dc.prompt.commitRerun({
      ...payload(),
      accepted: true,
      text: preview.promptAfter,
      baseRev: preview.baseRev
    })
    setBusy(null)
    if (!r.ok) {
      setError(`${r.error.code}: ${r.error.message}`)
      return
    }
    const data = r.data as { rev: number; text: string; feedbackId: string }
    toast.ok(`第 ${target.segmentNo} 段已保存 AI 修改稿 rev${data.rev}，反馈已记录`)
    await onConfirmed({
      mode: 'ai',
      text: data.text,
      feedbackId: data.feedbackId,
      feedback: payload()
    })
  }

  const runDirect = async (): Promise<void> => {
    if (!target) return
    if (!canSubmit) {
      toast.warn('先勾一个不满意项，或写清希望改成什么')
      return
    }
    // 直接重抽不改提示词：由调用方执行重跑并在拿到新旧正文后落库反馈
    setError('')
    await onConfirmed({ mode: 'direct', text: '', feedbackId: '', feedback: payload() })
  }

  const segNo = target?.segmentNo ?? 0
  const shotLabel = shot ? `镜头 ${shot.no}` : '镜头 —'

  return (
    <Modal
      open={open}
      title={`重跑反馈 · 段 ${pad2(segNo)}`}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        preview ? (
          <>
            <Button type="button" variant="ghost" onClick={() => setPreview(null)} disabled={busy !== null}>
              返回修改反馈
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => void confirmAi()}
              disabled={busy !== null || preview.rows.length === 0}
            >
              {busy === 'confirm' ? '保存中…' : '确认并重跑'}
            </Button>
          </>
        ) : (
          <>
            <Button type="button" variant="ghost" onClick={() => void runDirect()} disabled={busy !== null || !canSubmit}>
              {busy === 'direct' ? '提交中…' : '不改提示词，直接重抽'}
            </Button>
            <Button type="button" variant="primary" onClick={() => void runAi()} disabled={busy !== null || !canSubmit}>
              {busy === 'ai' ? 'AI 改写中…' : 'AI 改提示词后重跑'}
            </Button>
          </>
        )
      }
    >
      <div className="rerun-target">
        <strong>
          段 {pad2(segNo)} · {scope === 'segment' ? '整段' : `${shotLabel} · 第 ${atSec || '—'} 秒`}
        </strong>
        <span className="spacer" />
        <Select value={scope} aria-label="重跑范围" onChange={(e) => {
          const next = e.target.value as 'segment' | 'shot'
          setScope(next)
          if (next === 'segment') {
            setAtSec('')
          } else if (shot) {
            setAtSec(shot.startSec.toFixed(1))
          }
        }}>
          <option value="segment">整段</option>
          <option value="shot">指定镜头</option>
        </Select>
        {scope === 'shot' && shots.length > 1 ? (
          <Select
            value={String(shotNo ?? '')}
            aria-label="选择镜头"
            onChange={(e) => {
              const no = Number(e.target.value)
              setShotNo(no)
              const s = shots.find((x) => x.no === no)
              if (s) setAtSec(s.startSec.toFixed(1))
            }}
          >
            {shots.map((s) => (
              <option key={s.no} value={s.no}>
                镜头 {s.no}（{s.startSec.toFixed(1)}s）
              </option>
            ))}
          </Select>
        ) : null}
        <input
          className="input"
          style={{ maxWidth: 90 }}
          aria-label="秒点"
          placeholder="秒点"
          value={atSec}
          onChange={(e) => setAtSec(e.target.value)}
        />
      </div>

      {preview ? (
        <div className="rerun-preview">
          <p className="muted small">
            AI 改写完成：只显示改动的句子（未改动的正文不展开）。确认后会保存为新版本并重跑。
          </p>
          {preview.rows.length === 0 ? (
            <p className="muted">AI 没有改动任何句子。</p>
          ) : (
            <div className="vis-diff" style={{ maxHeight: 280 }}>
              {preview.rows.map((row, i) => (
                <div key={i} className={`drow ${row.kind}`}>
                  <span className="ln">{row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : '~'}</span>
                  <span className="tx">{row.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="section-title">哪里不满意</div>
          <div className="chips rerun-chips">
            {RERUN_ISSUES.map((chip) => (
              <button
                key={chip}
                type="button"
                aria-pressed={picked.includes(chip)}
                className={picked.includes(chip) ? 'chip on' : 'chip'}
                onClick={() => toggle(chip)}
              >
                {chip}
              </button>
            ))}
          </div>
          {picked.includes('其他') ? (
            <input
              className="input"
              placeholder="其他问题（如：手穿模）"
              value={other}
              onChange={(e) => setOther(e.target.value)}
            />
          ) : null}

          <div className="section-title" style={{ marginTop: 12 }}>
            希望改成（可空）
          </div>
          <textarea
            className="prompt-editor"
            rows={3}
            placeholder="如：打斗改成两下就收，别拖成大战"
            value={desired}
            onChange={(e) => setDesired(e.target.value)}
          />
        </>
      )}

      {error ? <p className="inline-error">{error}</p> : null}
    </Modal>
  )
}

/** 从分镜时间线（prefix 和）取每镜起点，供对话框自动带出镜头与秒点。 */
export function shotRefsOf(shots: { no: number; durSec: number }[]): RerunShotRef[] {
  let cursor = 0
  return shots.map((s) => {
    const start = cursor
    cursor += Number(s.durSec) || 0
    return { no: s.no, startSec: start }
  })
}
