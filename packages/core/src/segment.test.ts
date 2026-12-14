import { describe, expect, it } from 'vitest'
import { contentSecFor, framesForSeconds, planSegments, timingFor } from './segment'

describe('frame conversion', () => {
  it('matches the 17n+5 table', () => {
    expect(framesForSeconds(5)).toBe(124)
    expect(framesForSeconds(8)).toBe(192)
    expect(framesForSeconds(15)).toBe(362)
  })

  it('computes actual duration and content window', () => {
    const t = timingFor(15)
    expect(t.actualSec).toBeCloseTo(15.083, 3)
    expect(t.leadInSec).toBe(0.25)
    expect(t.tailOutSec).toBe(0.25)
    expect(t.contentSec).toBeCloseTo(14.583, 3)
    expect(contentSecFor(10)).toBeLessThan(10)
  })

  it('clamps request range', () => {
    expect(timingFor(1).requestedSec).toBe(4)
    expect(timingFor(30).requestedSec).toBe(15)
  })
})

describe('planSegments', () => {
  it('moves a whole shot to the next segment', () => {
    const r = planSegments([
      { id: 'a', durSec: 14 },
      { id: 'b', durSec: 2 }
    ])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.segments).toHaveLength(2)
    expect(r.segments[0]?.shots.map((s) => s.id)).toEqual(['a'])
    expect(r.segments[1]?.shots.map((s) => s.id)).toEqual(['b'])
    expect(r.segments[0]?.usedSec).toBe(14)
    expect(r.segments[0]?.usedSec).toBeLessThanOrEqual(r.segments[0]?.timing.contentSec ?? 0)
  })

  it('never exceeds the content window', () => {
    const shots = Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, durSec: 3.7 }))
    const r = planSegments(shots)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    for (const seg of r.segments) {
      expect(seg.usedSec).toBeLessThanOrEqual(seg.timing.contentSec + 1e-6)
      expect(seg.shots.length).toBeGreaterThan(0)
    }
    expect(r.segments.flatMap((s) => s.shots).map((s) => s.id)).toEqual(shots.map((s) => s.id))
  })

  it('rejects a single shot longer than the window', () => {
    const r = planSegments([{ id: 'x', durSec: 18 }])
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.reason).toBe('SHOT_TOO_LONG')
    expect(r.shotId).toBe('x')
  })

  it('chooses a tighter container for short content', () => {
    const r = planSegments([{ id: 'a', durSec: 5 }])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    const t = r.segments[0]!.timing
    expect(t.requestedSec).toBeLessThan(15)
    expect(t.contentSec).toBeGreaterThanOrEqual(5)
  })
})
