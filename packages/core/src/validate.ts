export type IssueLevel = 'error' | 'warn' | 'info'

export interface Issue {
  level: IssueLevel
  code: string
  message: string
  segmentNo?: number
  shotNo?: number
}

export interface ValidateShot {
  no: number
  durSec: number
  visual: string
  line?: string | null
  speaker?: string | null
  camera?: string | null
}

export interface ValidateSegment {
  no: number
  requestedSec: number
  frames: number
  actualSec: number
  contentSec: number
  shots: ValidateShot[]
}

export interface ValidateInput {
  segments: ValidateSegment[]
  dialogue?: { speaker: string; text: string }[]
}

const EPS = 1e-6

function normalize(text: string): string {
  return text.replace(/[\s，。！？、；：""''（）()《》…—\-.,!?;:'"]/g, '')
}

export function expectedFrames(requestedSec: number): number {
  const n = Math.max(1, Math.round((requestedSec * 24 - 5) / 17))
  return 17 * n + 5
}

export function validateStoryboard(input: ValidateInput): { issues: Issue[]; errors: number; warnings: number } {
  const issues: Issue[] = []
  const push = (level: IssueLevel, code: string, message: string, segmentNo?: number, shotNo?: number): void => {
    issues.push({ level, code, message, ...(segmentNo === undefined ? {} : { segmentNo }), ...(shotNo === undefined ? {} : { shotNo }) })
  }

  if (input.segments.length === 0) {
    push('error', 'NO_SEGMENT', '没有任何分段')
    return { issues, errors: 1, warnings: 0 }
  }

  for (const seg of input.segments) {
    if (seg.shots.length === 0) {
      push('error', 'EMPTY_SEGMENT', `第 ${seg.no} 段没有镜头`, seg.no)
      continue
    }
    const frames = expectedFrames(seg.requestedSec)
    if (seg.frames !== frames) {
      push('error', 'FRAME_MISMATCH', `第 ${seg.no} 段帧数 ${seg.frames} 与 17n+5 期望 ${frames} 不一致`, seg.no)
    }
    if (Math.abs(seg.actualSec - seg.frames / 24) > 1e-3) {
      push('error', 'ACTUAL_MISMATCH', `第 ${seg.no} 段实际时长与帧数不匹配`, seg.no)
    }
    if (Math.abs(seg.contentSec - (seg.actualSec - 1)) > 1e-3) {
      push('error', 'CONTENT_MISMATCH', `第 ${seg.no} 段内容窗不等于实际时长 −1s`, seg.no)
    }

    const used = seg.shots.reduce((a, s) => a + s.durSec, 0)
    if (used > seg.contentSec + EPS) {
      push('error', 'OVERFLOW', `第 ${seg.no} 段内容 ${used.toFixed(2)}s 超过内容窗 ${seg.contentSec.toFixed(2)}s`, seg.no)
    }
    for (const s of seg.shots) {
      if (s.durSec <= 0) push('error', 'BAD_DURATION', `第 ${seg.no} 段第 ${s.no} 镜时长非法`, seg.no, s.no)
      if (s.durSec > 14 + EPS) push('error', 'SHOT_TOO_LONG', `第 ${seg.no} 段第 ${s.no} 镜 ${s.durSec}s 超过 14s`, seg.no, s.no)
    }

    const first = seg.shots[0]!
    if (!first.camera) push('warn', 'FIRST_SHOT_MOTION', `第 ${seg.no} 段首镜未写机位，确认是否静止起幅`, seg.no, first.no)
    const last = seg.shots[seg.shots.length - 1]!
    if (last.line) push('warn', 'LAST_SHOT_HOLD', `第 ${seg.no} 段末镜有台词，确认是否留得住`, seg.no, last.no)
  }

  if (input.dialogue?.length) {
    const haystack = normalize(input.segments.flatMap((s) => s.shots.map((x) => x.line ?? '')).join(''))
    const missing = input.dialogue.filter((d) => d.text.trim() && !haystack.includes(normalize(d.text)))
    if (missing.length) {
      push(
        'warn',
        'DIALOGUE_MISSING',
        `有 ${missing.length} 条台词未出现在分镜里（如：${missing
          .slice(0, 3)
          .map((d) => `${d.speaker}「${d.text.slice(0, 12)}」`)
          .join('、')}）`
      )
    }
  }

  return {
    issues,
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length
  }
}
