import { LEAD_IN_SEC, MAX_REQUEST_SEC, TAIL_OUT_SEC, contentSecFor } from './segment'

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
  lineKind?: string | null
  size?: string | null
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
  /** 节奏模式：drama 时启用短剧防拖沓/防站桩内心戏体检 */
  paceMode?: 'drama' | 'infoflow'
  /** 短剧单集目标时长告警线（秒）；为 null/undefined 时不检查总时长上限 */
  durationWarnOverSec?: number | null
  /** true = 短剧提纯模式允许精简原台词，漏句降级为 info 而非 warn */
  allowDialogueTrim?: boolean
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
    const marginSec = LEAD_IN_SEC + TAIL_OUT_SEC
    if (Math.abs(seg.contentSec - (seg.actualSec - marginSec)) > 1e-3) {
      push('error', 'CONTENT_MISMATCH', `第 ${seg.no} 段内容窗不等于实际时长 −${marginSec}s`, seg.no)
    }

    const used = seg.shots.reduce((a, s) => a + s.durSec, 0)
    if (used > seg.contentSec + EPS) {
      push('error', 'OVERFLOW', `第 ${seg.no} 段内容 ${used.toFixed(2)}s 超过内容窗 ${seg.contentSec.toFixed(2)}s`, seg.no)
    }
    const maxShotSec = contentSecFor(MAX_REQUEST_SEC)
    for (const s of seg.shots) {
      if (s.durSec <= 0) push('error', 'BAD_DURATION', `第 ${seg.no} 段第 ${s.no} 镜时长非法`, seg.no, s.no)
      if (s.durSec > maxShotSec + EPS) {
        push('error', 'SHOT_TOO_LONG', `第 ${seg.no} 段第 ${s.no} 镜 ${s.durSec}s 超过 ${maxShotSec.toFixed(2)}s`, seg.no, s.no)
      }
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
      if (input.allowDialogueTrim) {
        push(
          'info',
          'DIALOGUE_TRIMMED',
          `短剧精炼已删减/改写 ${missing.length} 条原台词（确认核心剧情未丢即可）`
        )
      } else {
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
  }

  // 短剧防拖沓/防站桩内心戏体检
  if (input.paceMode === 'drama') {
    const allShots = input.segments.flatMap((seg) =>
      seg.shots.map((shot) => ({ segmentNo: seg.no, shot }))
    )
    const totalContentSec = allShots.reduce((acc, item) => acc + Math.max(0, item.shot.durSec), 0)
    if (
      typeof input.durationWarnOverSec === 'number' &&
      input.durationWarnOverSec > 0 &&
      totalContentSec > input.durationWarnOverSec + EPS
    ) {
      push(
        'warn',
        'DURATION_OVER_TARGET',
        `全集内容时长 ${totalContentSec.toFixed(1)}s 超过目标档位上限 ${input.durationWarnOverSec}s，建议删减废戏或先用「AI 精炼分集」拆成多集`
      )
    }

    // 连续内心戏 / 内心戏占比过高检查
    let innerTotal = 0
    let innerStreak = 0
    let streakStart: { segmentNo: number; shotNo: number } | null = null
    for (const item of allShots) {
      if (item.shot.lineKind === 'inner') {
        innerTotal++
        innerStreak++
        if (innerStreak === 1) streakStart = { segmentNo: item.segmentNo, shotNo: item.shot.no }
      } else {
        if (innerStreak >= 2 && streakStart) {
          push(
            'warn',
            'INNER_STREAK',
            `第 ${streakStart.segmentNo} 段第 ${streakStart.shotNo} 镜起连续 ${innerStreak} 镜均为内心戏，容易站桩拖节奏，建议把非核心内心戏改成可见动作/反应镜`,
            streakStart.segmentNo,
            streakStart.shotNo
          )
        }
        innerStreak = 0
        streakStart = null
      }
    }
    if (innerStreak >= 2 && streakStart) {
      push(
        'warn',
        'INNER_STREAK',
        `第 ${streakStart.segmentNo} 段第 ${streakStart.shotNo} 镜起连续 ${innerStreak} 镜均为内心戏，容易站桩拖节奏，建议把非核心内心戏改成可见动作/反应镜`,
        streakStart.segmentNo,
        streakStart.shotNo
      )
    }
    if (innerTotal >= 3 && allShots.length > 0 && innerTotal / allShots.length > 0.2) {
      push(
        'warn',
        'INNER_TOO_HIGH',
        `全集内心戏共 ${innerTotal}/${allShots.length} 镜（${Math.round((innerTotal / allShots.length) * 100)}%），偏高；短剧建议只保留核心内心戏，其余用眼神/动作外化`
      )
    }

    // 单镜注水拉长检查：区分「有短台词硬拉长」与「纯无台词情绪空镜/动作长镜」
    for (const item of allShots) {
      const chars = normalize(item.shot.line ?? '').length
      if (chars > 0 && chars < 24 && item.shot.durSec >= 8) {
        push(
          'warn',
          'SHOT_PADDED',
          `第 ${item.segmentNo} 段第 ${item.shot.no} 镜时长 ${item.shot.durSec}s 但台词仅 ${chars} 字，单镜明显偏长拖节奏，建议压紧到 2–5.5s`,
          item.segmentNo,
          item.shot.no
        )
      } else if (chars === 0 && item.shot.durSec >= 10) {
        push(
          'warn',
          'SILENT_SHOT_LONG',
          `第 ${item.segmentNo} 段第 ${item.shot.no} 镜无台词且长达 ${item.shot.durSec}s，确认是否有意留白渲染情绪（否则建议收紧以省算力）`,
          item.segmentNo,
          item.shot.no
        )
      }
    }

    // 连续 3 镜及以上固定机位且同景别站桩检查
    let staticStreak = 0
    let staticSize = ''
    let staticStart: { segmentNo: number; shotNo: number } | null = null
    const flushStatic = (): void => {
      if (staticStreak >= 3 && staticStart) {
        push(
          'warn',
          'STATIC_STREAK',
          `第 ${staticStart.segmentNo} 段第 ${staticStart.shotNo} 镜起连续 ${staticStreak} 镜均为固定机位「${staticSize}」，画面可能单调站桩，建议拉开景别或增加推拉切镜`,
          staticStart.segmentNo,
          staticStart.shotNo
        )
      }
      staticStreak = 0
      staticSize = ''
      staticStart = null
    }
    for (const item of allShots) {
      const cam = (item.shot.camera ?? '').trim()
      const sz = (item.shot.size ?? '').trim()
      const isStatic = cam === '固定' || cam === '固定机位'
      if (isStatic && sz) {
        if (staticStreak > 0 && sz === staticSize) {
          staticStreak++
        } else {
          flushStatic()
          staticStreak = 1
          staticSize = sz
          staticStart = { segmentNo: item.segmentNo, shotNo: item.shot.no }
        }
      } else {
        flushStatic()
      }
    }
    flushStatic()
  }

  return {
    issues,
    errors: issues.filter((i) => i.level === 'error').length,
    warnings: issues.filter((i) => i.level === 'warn').length
  }
}
