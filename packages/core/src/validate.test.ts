import { describe, expect, it } from 'vitest'
import { expectedFrames, validateStoryboard } from './validate'
import type { ValidateSegment } from './validate'

function seg(no: number, shots: { no: number; durSec: number; line?: string; camera?: string }[]): ValidateSegment {
  const frames = expectedFrames(15)
  return {
    no,
    requestedSec: 15,
    frames,
    actualSec: frames / 24,
    contentSec: frames / 24 - 0.5,
    shots: shots.map((s) => ({ no: s.no, durSec: s.durSec, visual: 'v', line: s.line ?? null, camera: s.camera ?? '中景' }))
  }
}

describe('validateStoryboard', () => {
  it('passes a healthy board', () => {
    const r = validateStoryboard({ segments: [seg(1, [{ no: 1, durSec: 5 }, { no: 2, durSec: 6 }])] })
    expect(r.errors).toBe(0)
  })

  it('detects overflow', () => {
    const r = validateStoryboard({ segments: [seg(1, [{ no: 1, durSec: 14 }, { no: 2, durSec: 2 }])] })
    expect(r.issues.some((i) => i.code === 'OVERFLOW')).toBe(true)
  })

  it('detects frame mismatch', () => {
    const s = seg(1, [{ no: 1, durSec: 5 }])
    s.frames = 100
    const r = validateStoryboard({ segments: [s] })
    expect(r.issues.some((i) => i.code === 'FRAME_MISMATCH')).toBe(true)
  })

  it('warns on first-shot camera and last-shot line', () => {
    const s = seg(1, [{ no: 1, durSec: 5, camera: '' }, { no: 2, durSec: 4, line: '走' }])
    const r = validateStoryboard({ segments: [s] })
    expect(r.issues.some((i) => i.code === 'FIRST_SHOT_MOTION')).toBe(true)
    expect(r.issues.some((i) => i.code === 'LAST_SHOT_HOLD')).toBe(true)
  })

  it('reports missing dialogue', () => {
    const r = validateStoryboard({
      segments: [seg(1, [{ no: 1, durSec: 5, line: '你好' }])],
      dialogue: [{ speaker: '小明', text: '走。' }]
    })
    expect(r.issues.some((i) => i.code === 'DIALOGUE_MISSING')).toBe(true)
  })

  it('rejects empty board', () => {
    expect(validateStoryboard({ segments: [] }).errors).toBe(1)
  })

  it('downgrades trimmed dialogue to info in drama refine mode', () => {
    const r = validateStoryboard({
      segments: [seg(1, [{ no: 1, durSec: 5, line: '你好' }, { no: 2, durSec: 2 }])],
      dialogue: [{ speaker: '小明', text: '走。' }],
      paceMode: 'drama',
      allowDialogueTrim: true
    })
    expect(r.warnings).toBe(0)
    expect(r.issues.some((i) => i.code === 'DIALOGUE_MISSING')).toBe(false)
    expect(r.issues.some((i) => i.code === 'DIALOGUE_TRIMMED' && i.level === 'info')).toBe(true)
  })

  it('flags drama pacing issues: duration over target, inner streak, high inner ratio, static streak', () => {
    const frames = expectedFrames(15)
    const makeSeg = (no: number, shots: ValidateSegment['shots']): ValidateSegment => ({
      no,
      requestedSec: 15,
      frames,
      actualSec: frames / 24,
      contentSec: frames / 24 - 0.5,
      shots
    })
    const r = validateStoryboard({
      paceMode: 'drama',
      durationWarnOverSec: 20,
      segments: [
        makeSeg(1, [
          { no: 1, durSec: 4, visual: '站着想', line: '心声1', lineKind: 'inner', size: '中景', camera: '固定' },
          { no: 2, durSec: 4, visual: '继续想', line: '心声2', lineKind: 'inner', size: '中景', camera: '固定' },
          { no: 3, durSec: 4, visual: '还在想', line: '心声3', lineKind: 'inner', size: '中景', camera: '固定' }
        ]),
        makeSeg(2, [
          { no: 1, durSec: 5, visual: '说话', line: '行吧', lineKind: 'dialogue', size: '近景', camera: '推近' },
          { no: 2, durSec: 5, visual: '走开', line: null, lineKind: null, size: '全景', camera: '跟拍' }
        ])
      ]
    })
    expect(r.issues.some((i) => i.code === 'DURATION_OVER_TARGET')).toBe(true)
    expect(r.issues.some((i) => i.code === 'INNER_STREAK')).toBe(true)
    expect(r.issues.some((i) => i.code === 'INNER_TOO_HIGH')).toBe(true)
    expect(r.issues.some((i) => i.code === 'STATIC_STREAK')).toBe(true)
  })

  it('flags padded single shot in drama mode but allows 8-9s silent mood shots', () => {
    const r = validateStoryboard({
      paceMode: 'drama',
      segments: [
        seg(1, [{ no: 1, durSec: 9, line: '欢迎光临。' }, { no: 2, durSec: 3 }]),
        seg(2, [{ no: 1, durSec: 8.5 }, { no: 2, durSec: 3 }]),
        seg(3, [{ no: 1, durSec: 10.5 }, { no: 2, durSec: 3 }])
      ]
    })
    expect(r.issues.filter((i) => i.code === 'SHOT_PADDED')).toHaveLength(1)
    expect(r.issues.filter((i) => i.code === 'SILENT_SHOT_LONG')).toHaveLength(1)
  })
})
