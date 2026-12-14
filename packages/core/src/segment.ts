export const FPS = 24
export const MIN_REQUEST_SEC = 4
export const MAX_REQUEST_SEC = 15
export const LEAD_IN_SEC = 0.25
export const TAIL_OUT_SEC = 0.25

export interface Timing {
  requestedSec: number
  frames: number
  actualSec: number
  leadInSec: number
  tailOutSec: number
  contentSec: number
}

/** 模型按 17n+5 出帧，取与请求秒数最接近的合法帧数 */
export function framesForSeconds(requestedSec: number): number {
  const n = Math.max(1, Math.round((requestedSec * FPS - 5) / 17))
  return 17 * n + 5
}

export function timingFor(requestedSec: number): Timing {
  const sec = Math.min(MAX_REQUEST_SEC, Math.max(MIN_REQUEST_SEC, requestedSec))
  const frames = framesForSeconds(sec)
  const actualSec = frames / FPS
  const contentSec = Math.max(0, actualSec - LEAD_IN_SEC - TAIL_OUT_SEC)
  return { requestedSec: sec, frames, actualSec, leadInSec: LEAD_IN_SEC, tailOutSec: TAIL_OUT_SEC, contentSec }
}

export function contentSecFor(requestedSec: number): number {
  return timingFor(requestedSec).contentSec
}

export interface ShotInput {
  id: string
  durSec: number
}

export interface SegmentPlan {
  index: number
  timing: Timing
  usedSec: number
  shots: ShotInput[]
}

export type PlanResult =
  | { ok: true; segments: SegmentPlan[]; totalSec: number }
  | { ok: false; reason: 'SHOT_TOO_LONG' | 'EMPTY'; shotId?: string; message: string }

const EPS = 1e-6

/**
 * 整镜不切：按顺序装填，装不下整镜后移；容器按内容窗选最小可用请求秒数。
 */
export function planSegments(shots: ShotInput[], maxRequestSec = MAX_REQUEST_SEC): PlanResult {
  if (shots.length === 0) return { ok: false, reason: 'EMPTY', message: '没有镜头' }
  const capacity = contentSecFor(maxRequestSec)

  const tooLong = shots.find((s) => s.durSec > capacity + EPS)
  if (tooLong) {
    return {
      ok: false,
      reason: 'SHOT_TOO_LONG',
      shotId: tooLong.id,
      message: `单镜 ${tooLong.durSec}s 超过 ${maxRequestSec}s 段的内容窗 ${capacity.toFixed(2)}s`
    }
  }

  const groups: ShotInput[][] = []
  let current: ShotInput[] = []
  let used = 0
  for (const shot of shots) {
    if (sumWith(used, shot) > capacity + EPS) {
      if (current.length) groups.push(current)
      current = [shot]
      used = shot.durSec
    } else {
      current.push(shot)
      used += shot.durSec
    }
  }
  if (current.length) groups.push(current)

  const segments: SegmentPlan[] = groups.map((group, i) => {
    const sum = round3(group.reduce((a, s) => a + s.durSec, 0))
    const requested = chooseRequestSec(sum, maxRequestSec)
    const timing = timingFor(requested)
    if (sum > timing.contentSec + EPS) {
      throw new Error(`内部错误：段内容 ${sum}s 超过容器 ${timing.contentSec}s`)
    }
    return { index: i + 1, timing, usedSec: sum, shots: group }
  })

  const totalSec = round3(shots.reduce((a, s) => a + s.durSec, 0))
  return { ok: true, segments, totalSec }
}

function sumWith(used: number, shot: ShotInput): number {
  return round3(used + shot.durSec)
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}

export function chooseRequestSec(content: number, maxRequestSec = MAX_REQUEST_SEC): number {
  for (let s = MIN_REQUEST_SEC; s <= maxRequestSec; s++) {
    if (contentSecFor(s) + EPS >= content) return s
  }
  return maxRequestSec
}

