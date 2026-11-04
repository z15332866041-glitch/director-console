import { describe, expect, it } from 'vitest'
import { AUDIO_LIMITS, allocateAudioRefs, validateAudioPlan } from './audioRefs'

const s = (character: string, durationSec: number, isLead = false) => ({
  character,
  durationSec,
  isLead,
  path: `${character}-${durationSec}.wav`
})

describe('allocateAudioRefs', () => {
  it('single speaker prefers 10s', () => {
    const r = allocateAudioRefs(['小明'], [s('小明', 5), s('小明', 10)])
    expect(r.clips).toHaveLength(1)
    expect(r.clips[0]?.durationSec).toBe(10)
    expect(r.totalSec).toBe(10)
  })

  it('lead 10s + supporting 5s', () => {
    const r = allocateAudioRefs(['小明', '小红'], [s('小明', 10, true), s('小红', 5), s('小红', 10)])
    expect(r.totalSec).toBe(15)
    expect(r.clips.map((c) => c.durationSec)).toEqual([10, 5])
    expect(r.missing).toEqual([])
  })

  it('caps at 3 clips and reports missing', () => {
    const r = allocateAudioRefs(
      ['a', 'b', 'c', 'd'],
      [s('a', 5), s('b', 5), s('c', 5), s('d', 5)]
    )
    expect(r.clips).toHaveLength(3)
    expect(r.missing).toContain('d')
  })

  it('does not exceed 15s total', () => {
    const r = allocateAudioRefs(['a', 'b'], [s('a', 10), s('b', 10)], { maxTotalSec: 15 })
    expect(r.totalSec).toBeLessThanOrEqual(15)
    expect(r.clips[1]?.durationSec).toBe(5)
  })
})

describe('validateAudioPlan', () => {
  it('h3 allows 3 clips and 15s', () => {
    expect(validateAudioPlan('h3', { clipCount: 3, totalSec: 15, hasVisualRef: false }).ok).toBe(true)
    expect(validateAudioPlan('h3', { clipCount: 4, totalSec: 15, hasVisualRef: false }).ok).toBe(false)
  })

  it('seedance 2.0 forbids audio-only', () => {
    expect(validateAudioPlan('seedance-2.0', { clipCount: 1, totalSec: 5, hasVisualRef: false }).ok).toBe(false)
    expect(validateAudioPlan('seedance-2.0', { clipCount: 1, totalSec: 5, hasVisualRef: true }).ok).toBe(true)
  })

  it('seedance 2.5 allows 10 clips and 30s', () => {
    expect(validateAudioPlan('seedance-2.5', { clipCount: 10, totalSec: 30, hasVisualRef: false }).ok).toBe(true)
    expect(validateAudioPlan('seedance-2.5', { clipCount: 10, totalSec: 31, hasVisualRef: false }).ok).toBe(false)
    expect(AUDIO_LIMITS['seedance-2.5'].maxClips).toBe(10)
  })
})
