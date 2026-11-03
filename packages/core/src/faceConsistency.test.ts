import { describe, expect, it } from 'vitest'
import { checkFaceConsistency, cosine } from './faceConsistency'

describe('cosine', () => {
  it('is 1 for identical and 0 for orthogonal', () => {
    expect(cosine([1, 0], [1, 0])).toBeCloseTo(1)
    expect(cosine([1, 0], [0, 1])).toBeCloseTo(0)
  })
})

describe('checkFaceConsistency', () => {
  const refs = [{ character: '小明', embedding: [1, 0, 0] }]

  it('passes matching faces', () => {
    const r = checkFaceConsistency(refs, [{ segmentNo: 1, character: '小明', embedding: [0.9, 0.1, 0] }])
    expect(r.issues).toHaveLength(0)
  })

  it('flags face drift', () => {
    const r = checkFaceConsistency(refs, [{ segmentNo: 2, character: '小明', embedding: [0, 1, 0] }])
    expect(r.issues.some((i) => i.code === 'FACE_DRIFT')).toBe(true)
    expect(r.flagged).toBe(1)
  })

  it('flags low confidence as info', () => {
    const r = checkFaceConsistency(refs, [
      { segmentNo: 1, character: '小明', embedding: [1, 0, 0], confidence: 0.2 }
    ])
    expect(r.issues.some((i) => i.code === 'LOW_CONFIDENCE' && i.level === 'info')).toBe(true)
  })

  it('flags unknown character', () => {
    const r = checkFaceConsistency(refs, [{ segmentNo: 1, character: '小红', embedding: [1, 0, 0] }])
    expect(r.issues.some((i) => i.code === 'UNKNOWN_CHARACTER')).toBe(true)
  })
})
