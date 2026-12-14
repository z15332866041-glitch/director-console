/**
 * 生成时长口径：该段内容窗（content_sec）+ 前后各 0.25s 气口 = +0.5s，四舍五入到帧，封顶 15s。
 * 与渲染层 visualTimeline.ts 的 generationPlan 保持一致（主进程与 renderer 不共享运行时模块）。
 */
export const MAX_GENERATION_SEC = 15
export const GENERATION_PADDING_SEC = 0.5
export const DEFAULT_FPS = 24

export interface GenerationDuration {
  /** 实际发给工作流的秒数（未按 fps 量化）。 */
  targetSec: number
  /** frames 槽要发送的帧数。 */
  frames: number
  /** seconds 槽要发送的字符串（保留 1 位小数）。 */
  secondsValue: string
  /** 是否被 15s 上限截断。 */
  capped: boolean
}

export function generationDuration(contentSec: number, fps = DEFAULT_FPS): GenerationDuration | null {
  const content = Number(contentSec)
  if (!Number.isFinite(content) || content <= 0) return null
  const raw = content + GENERATION_PADDING_SEC
  const targetSec = Math.min(MAX_GENERATION_SEC, Math.max(1, raw))
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_FPS
  return {
    targetSec,
    frames: Math.round(targetSec * safeFps),
    secondsValue: String(Math.round(targetSec * 10) / 10),
    capped: raw > MAX_GENERATION_SEC
  }
}
