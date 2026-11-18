/** 生成页镜头墙的纯逻辑：段 + 生成任务 + 审批 → 卡片；筛选/搜索/统计。无 DOM，便于单测。 */

export type SegState = 'ok' | 'waiting' | 'running' | 'failed' | 'cancelled' | 'idle'
export type SegFilter = 'all' | 'running' | 'failed' | 'cancelled' | 'waiting' | 'idle'

export interface SegmentLike {
  no: number
  timing: { actualSec: number; contentSec: number }
  /** 本段被分镜图剥离的镜头数（storyboard.get 返回） */
  strippedShots?: number
  /** true = 本段所有镜头都已改为分镜图单独生成 */
  allShotsStripped?: boolean
  /** storyboard.get 会带镜头；生成页重跑对话框用来自动带出镜头号与秒点 */
  shots?: { no: number; durSec: number }[]
  genre?: string
}

export interface GenTaskLike {
  id: string
  segmentNo: number
  version: number
  state: string
  file: string | null
  errorCode: string | null
  errorMessage?: string | null
  elapsedMs?: number | null
  /** RunningHub 平台任务号（可在后台 API 任务列表检索） */
  remoteTaskId?: string | null
  /** 上游原始失败响应 */
  rawError?: string | null
}

export interface ApprovalLike {
  segmentNo: number
  verdict: string | null
  note?: string | null
}

export interface SegmentCard {
  no: number
  durSec: number
  state: SegState
  version: number
  versionCount: number
  file: string | null
  taskId: string | null
  errorCode: string | null
  errorMessage: string | null
  /** RunningHub 平台任务号 */
  remoteTaskId?: string | null
  /** 上游原始失败响应 */
  rawError?: string | null
  elapsedMs?: number | null
  verdict: string | null
  note: string | null
  /** true = 最新任务只是排队，还没提交到供应商（和「生成中」区分开） */
  queued?: boolean
  /** 本段被分镜图剥离的镜头数；旧卡片/测试构造可省略 */
  strippedShots?: number
  /** true = 本段所有镜头都已改为分镜图单独生成 */
  allShotsStripped?: boolean
}

export const SEG_FILTERS: { key: SegFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'running', label: '生成中' },
  { key: 'failed', label: '失败' },
  { key: 'cancelled', label: '已中断' },
  { key: 'waiting', label: '待审批' },
  { key: 'idle', label: '待生成' }
]

export const STATE_LABEL: Record<SegState, string> = {
  ok: '成功',
  waiting: '待审批',
  running: '生成中',
  failed: '失败',
  cancelled: '已中断',
  idle: '待生成'
}

export const STATE_BADGE: Record<SegState, string> = {
  ok: 'b-ok',
  waiting: 'b-wait',
  running: 'b-run',
  failed: 'b-bad',
  cancelled: 'b-idle',
  idle: 'b-idle'
}

/** 卡片圆点颜色（原型里成功绿 / 失败红 / 其他灰）。 */
export function stateDot(state: SegState): string {
  if (state === 'ok') return 'var(--ok)'
  if (state === 'failed') return 'var(--danger)'
  if (state === 'running') return 'var(--accent)'
  return 'var(--muted)'
}

function stateOf(task: GenTaskLike | undefined, verdict: string | null): SegState {
  if (!task) return 'idle'
  const s = task.state
  if (s === 'queued' || s === 'running') return 'running'
  if (s === 'failed') return 'failed'
  if (s === 'cancelled') return 'cancelled'
  if (s === 'done') {
    if (verdict === 'pass') return 'ok'
    if (verdict === 'reject') return 'failed'
    return 'waiting'
  }
  return 'idle'
}

export function buildSegmentCards(input: {
  segments: SegmentLike[]
  tasks: GenTaskLike[]
  approvals: ApprovalLike[]
}): SegmentCard[] {
  const bySeg = new Map<number, GenTaskLike[]>()
  for (const t of input.tasks) {
    const list = bySeg.get(t.segmentNo) ?? []
    list.push(t)
    bySeg.set(t.segmentNo, list)
  }
  const verdictOf = new Map<number, ApprovalLike>()
  for (const a of input.approvals) verdictOf.set(a.segmentNo, a)

  return input.segments
    .map((seg) => {
      const list = (bySeg.get(seg.no) ?? []).slice().sort((a, b) => a.version - b.version)
      const latest = list[list.length - 1]
      const approval = verdictOf.get(seg.no)
      const verdict = approval?.verdict ?? null
      const state = stateOf(latest, verdict)
      return {
        no: seg.no,
        durSec: Number(seg.timing?.actualSec ?? seg.timing?.contentSec ?? 0) || 0,
        state,
        version: latest?.version ?? 0,
        versionCount: list.length,
        file: latest?.file ?? null,
        taskId: latest?.id ?? null,
        errorCode: latest?.errorCode ?? null,
        errorMessage: latest?.errorMessage ?? null,
        remoteTaskId: latest?.remoteTaskId ?? null,
        rawError: latest?.rawError ?? null,
        elapsedMs: latest?.elapsedMs ?? null,
        queued: String(latest?.state ?? '') === 'queued',
        verdict,
        note: approval?.note ?? null,
        strippedShots: Number(seg.strippedShots ?? 0) || 0,
        allShotsStripped: seg.allShotsStripped === true
      }
    })
    .sort((a, b) => a.no - b.no)
}

export function filterSegmentCards(cards: SegmentCard[], filter: SegFilter, query: string): SegmentCard[] {
  const q = query.trim()
  return cards.filter((c) => {
    if (filter !== 'all' && c.state !== filter) return false
    if (q && !String(c.no).includes(q)) return false
    return true
  })
}

export function summarize(cards: SegmentCard[]): Record<SegState | 'total', number> {
  const out: Record<SegState | 'total', number> = { total: cards.length, ok: 0, waiting: 0, running: 0, failed: 0, cancelled: 0, idle: 0 }
  for (const c of cards) out[c.state] += 1
  return out
}

/** 毫秒 → mm:ss（超过 1 小时显示 h:mm:ss） */
export function formatElapsed(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '00:00'
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

/** 卡片上的一句话状态补充：失败原因或审批结论。running 时可传实时耗时。 */
export function cardHint(card: SegmentCard, liveElapsedMs?: number | null): string {
  if (card.allShotsStripped === true && card.state === 'idle') return '全部镜头已改为分镜图单独生成'
  if (card.state === 'failed') {
    if (card.verdict === 'reject') return card.note ? `已驳回 · ${card.note}` : '已驳回'
    return card.errorMessage || card.errorCode || '失败'
  }
  if (card.state === 'running') {
    if (card.queued === true) {
      const ms = liveElapsedMs ?? null
      return ms === null || ms === undefined ? '排队中 · 等待开始' : `排队中 · 已等 ${formatElapsed(ms)}`
    }
    const ms = liveElapsedMs ?? card.elapsedMs ?? null
    return ms === null || ms === undefined ? '生成中…' : `生成中 · 已跑 ${formatElapsed(ms)}`
  }
  if (card.state === 'cancelled') return '已中断（远程任务无法退款）'
  if (card.state === 'idle') return '还没有生成任务'
  if (card.state === 'waiting') return '出片待审批'
  return '已通过'
}
