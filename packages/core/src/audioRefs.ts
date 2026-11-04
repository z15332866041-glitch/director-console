export interface VoiceSample {
  character: string
  path: string
  durationSec: number
  isLead?: boolean
  priority?: number
}

export interface AudioAllocation {
  clips: VoiceSample[]
  totalSec: number
  missing: string[]
  truncatedCharacters: string[]
  note: string
}

/**
 * H3 参考音频分配：
 * - 最多 3 条；每条 2–15s；合计 ≤15s
 * - 单人画面：默认 10s；多人：主角优先 10s，配角 5s
 * - 不够 15s 不硬凑；超过 3 人或总时长不够时明确返回 missing
 */
export function allocateAudioRefs(
  speakers: string[],
  samples: VoiceSample[],
  opts: { maxClips?: number; maxTotalSec?: number; perClipMax?: number } = {}
): AudioAllocation {
  const maxClips = opts.maxClips ?? 3
  const maxTotalSec = opts.maxTotalSec ?? 15
  const perClipMax = opts.perClipMax ?? 15
  const unique = [...new Set(speakers.filter((s) => s && s !== '未知'))]
  const clips: VoiceSample[] = []
  const missing: string[] = []
  const truncatedCharacters: string[] = []
  const single = unique.length === 1

  const byChar = (c: string): VoiceSample[] =>
    samples
      .filter((s) => s.character === c && s.durationSec >= 2)
      .sort((a, b) => (b.isLead ? 1 : 0) - (a.isLead ? 1 : 0) || a.durationSec - b.durationSec)

  let total = 0
  for (const c of unique) {
    if (clips.length >= maxClips) {
      missing.push(c)
      continue
    }
    const candidates = byChar(c)
    if (candidates.length === 0) {
      missing.push(c)
      continue
    }
    const want = single ? 10 : candidates.some((s) => s.isLead) ? 10 : 5
    const preferred =
      candidates.find((s) => s.durationSec >= want && s.durationSec <= perClipMax) ??
      candidates.find((s) => s.durationSec <= perClipMax) ??
      candidates[0]!
    const duration = Math.min(preferred.durationSec, perClipMax, maxTotalSec - total)
    if (duration < 2) {
      missing.push(c)
      truncatedCharacters.push(c)
      continue
    }
    clips.push({ ...preferred, durationSec: duration })
    total += duration
  }

  const note = single
    ? '单人画面：优先 10s 样本'
    : clips.length < unique.length
      ? `H3 最多 3 条 / 合计 15s，${missing.length} 个角色未分配`
      : '多人画面：主角 10s + 配角 5s'
  return { clips, totalSec: Number(total.toFixed(2)), missing, truncatedCharacters, note }
}
