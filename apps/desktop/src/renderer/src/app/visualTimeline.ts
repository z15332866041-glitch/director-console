/** 分镜时间线 / 提示词时间条的纯布局逻辑：只做数学，不碰 DOM，便于单测。 */

export interface ShotLike {
  /** shot 表 id：分镜图弹窗按镜头定位 */
  id?: string
  no: number
  durSec: number
  size?: string | null
  camera?: string | null
  visual: string
  line?: string | null
  speaker?: string | null
  /** 台词分类：dialogue 对白 / vo 旁白 / inner 心声 / action 动作 */
  lineKind?: string | null
  sound?: string | null
  /** 该镜头所属剧本场次（1 起） */
  sceneIndex?: number | null
  /** true = 该镜已开启分镜图，将从整段生成中剥离 */
  boardEnabled?: boolean
}

export interface SegmentLike {
  no: number
  scene?: string | null
  status: string
  version: number
  timing: { requestedSec: number; frames?: number; actualSec: number; contentSec: number }
  shots: ShotLike[]
}

export interface TrackBlock {
  /** shot 表 id；旧数据/空态可能没有 */
  id: string
  no: number
  sceneIndex: number | null
  size: string
  camera: string
  durSec: number
  leftPct: number
  widthPct: number
  speaker: string | null
  line: string | null
  visual: string
  sound: string | null
  boardEnabled: boolean
}

/** 时间条里的镜头色：按说话人稳定取色，跨页面（分镜/提示词）同一角色同色。 */
export const VIS_COLORS = 8

export function speakerTone(name: string | null | undefined): number {
  if (!name) return 0
  let h = 0
  for (const ch of name.trim()) h = (h * 31 + ch.codePointAt(0)!) % 100000
  return h % VIS_COLORS
}

export function colorVar(tone: number): string {
  return `var(--vis-c${(tone % VIS_COLORS) + 1})`
}

/** 每段容器时长：优先用分镜落库的 requestedSec，退回镜头时长之和。 */
export function segmentSeconds(seg: SegmentLike): number {
  const requested = Number(seg.timing?.requestedSec) || 0
  if (requested > 0) return requested
  return seg.shots.reduce((a, s) => a + (Number(s.durSec) || 0), 0) || 15
}

/** 生成时长口径（与主进程 generationDuration 一致）：内容窗 + 前后各 0.25s 气口（共 0.5s），封顶 15s。 */
export const GEN_MAX_SEC = 15
export const GEN_PADDING_SEC = 0.5

export interface GenerationPlan {
  targetSec: number
  frames: number
  capped: boolean
}

export function generationPlan(contentSec: number, fps = 24): GenerationPlan | null {
  const content = Number(contentSec)
  if (!Number.isFinite(content) || content <= 0) return null
  const raw = content + GEN_PADDING_SEC
  const targetSec = Math.min(GEN_MAX_SEC, Math.max(1, raw))
  const safeFps = Number(fps) > 0 ? Number(fps) : 24
  return {
    targetSec: Math.round(targetSec * 100) / 100,
    frames: Math.round(targetSec * safeFps),
    capped: raw > GEN_MAX_SEC
  }
}

/** 分镜段标题旁的一句话：生成 13.17s（12.67 + 前后 0.25s） */
export function generationLabel(contentSec: number, fps = 24): string | null {
  const plan = generationPlan(contentSec, fps)
  if (!plan) return null
  const content = Math.round(Number(contentSec) * 100) / 100
  const cap = plan.capped ? `，封顶 ${GEN_MAX_SEC}s` : ''
  return `生成 ${plan.targetSec}s（${content} + 前后 0.25s${cap}）`
}

/**
 * 镜头按时长成比例铺满 15s 轨道。
 * 镜头总时长超过容器时按总和归一，避免溢出；sum=0 时返回空数组（由页面显示空态）。
 */
export function trackLayout(shots: ShotLike[], totalSec: number): TrackBlock[] {
  const sum = shots.reduce((a, s) => a + Math.max(0, Number(s.durSec) || 0), 0)
  const base = Math.max(Number(totalSec) || 0, sum, 0)
  if (shots.length === 0 || sum <= 0 || base <= 0) return []
  let acc = 0
  return shots.map((s) => {
    const dur = Math.max(0, Number(s.durSec) || 0)
    const leftPct = round4((acc / base) * 100)
    acc += dur
    const widthPct = round4((dur / base) * 100)
    return {
      id: s.id ?? '',
      no: s.no,
      sceneIndex: s.sceneIndex ?? null,
      boardEnabled: s.boardEnabled === true,
      size: (s.size ?? '').trim(),
      camera: (s.camera ?? '').trim(),
      durSec: dur,
      leftPct,
      widthPct,
      speaker: s.speaker?.trim() || null,
      line: s.line?.trim() || null,
      visual: s.visual ?? '',
      sound: s.sound ?? null
    }
  })
}

/** 时间条的累计时间点（0/5/10/15…秒），供刻度尺使用。 */
export function rulerTicks(totalSec: number, step = 5): number[] {
  const total = Math.max(0, Number(totalSec) || 0)
  if (total <= 0) return []
  const out: number[] = []
  for (let t = 0; t < total; t += step) out.push(t)
  out.push(total)
  return out
}

export function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

export function shotSizeLabel(size: string): string {
  return size || '未填景别'
}

const STATUS_LABEL: Record<string, string> = {
  pending: '待生成',
  queued: '排队中',
  running: '生成中',
  awaiting_review: '待审批',
  approved: '已通过',
  redo: '待重做',
  skipped: '已跳过',
  locked: '已锁版'
}

export function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status
}

export type StatusTone = 'ok' | 'wait' | 'run' | 'idle' | 'bad'

export function statusTone(status: string): StatusTone {
  if (status === 'locked' || status === 'approved') return 'ok'
  if (status === 'awaiting_review') return 'wait'
  if (status === 'running' || status === 'queued') return 'run'
  if (status === 'redo') return 'bad'
  return 'idle'
}

/** 一个镜头在轨道里能不能放下气泡文字（窄镜头只留色点，避免压字）。 */
export function bubbleFits(widthPct: number, trackPx = 900): boolean {
  return (widthPct / 100) * trackPx >= 96
}

/** 根据 1 起 sceneIndex 查场景名；查不到返回 null。 */
export function shotSceneName(sceneIndex: number | null | undefined, sceneNames: string[]): string | null {
  const idx = Number(sceneIndex)
  if (!Number.isInteger(idx) || idx < 1) return null
  const name = (sceneNames[idx - 1] ?? '').trim()
  return name || null
}

/** 收集一段内实际用到的所有场景名（去重保序）；镜头未标 sceneIndex 时退回 seg.scene。 */
export function segmentSceneNames(seg: SegmentLike, sceneNames: string[]): string[] {
  const out: string[] = []
  for (const sh of seg.shots) {
    const name = shotSceneName(sh.sceneIndex, sceneNames)
    if (name && !out.includes(name)) out.push(name)
  }
  if (out.length === 0 && seg.scene?.trim()) out.push(seg.scene.trim())
  return out
}

export interface PreviewRefLike {
  name: string
  path: string
  exists: boolean
  source?: string
}

/**
 * 为单镜头挑预览参考图：当一段包含多个场景时，按镜头自己的场景名匹配对应 `场景:xxx` 参考图，
 * 匹配不到再退回本段第一张可用参考图。
 */
export function resolveShotSceneRef<T extends PreviewRefLike>(
  refs: T[] | undefined,
  sceneName: string | null | undefined
): T | null {
  if (!refs || refs.length === 0) return null
  const existing = refs.filter((r) => r.exists)
  if (existing.length === 0) return null
  const target = (sceneName ?? '').trim()
  if (target) {
    const sceneRefs = existing.filter((r) => (r.source ?? '').startsWith('场景:'))
    const labelOf = (r: T) => (r.source ?? '').replace(/^场景:/, '').replace(/（.*$/, '').trim()
    const exact = sceneRefs.find((r) => labelOf(r) === target || r.name === target)
    if (exact) return exact
    const fuzzy = sceneRefs.find((r) => {
      const lbl = labelOf(r)
      return (lbl && (lbl.includes(target) || target.includes(lbl))) || r.name.includes(target) || target.includes(r.name)
    })
    if (fuzzy) return fuzzy
  }
  return existing[0] ?? null
}
