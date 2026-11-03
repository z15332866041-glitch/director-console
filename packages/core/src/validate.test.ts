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
    contentSec: frames / 24 - 1,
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
})
