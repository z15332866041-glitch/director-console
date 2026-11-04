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

  it('lead 10s only when lead and support share a segment', () => {
    const r = allocateAudioRefs(['小明', '小红'], [s('小明', 10, true), s('小红', 5), s('小红', 10)])
    expect(r.totalSec).toBe(10)
    expect(r.clips.map((c) => c.durationSec)).toEqual([10])
    expect(r.missing).toEqual(['小红'])
  })

  it('all 5s samples are treated as no audio', () => {
    const r = allocateAudioRefs(
      ['a', 'b', 'c', 'd'],
      [s('a', 5), s('b', 5), s('c', 5), s('d', 5)]
    )
    expect(r.clips).toHaveLength(0)
    expect(r.note).toContain('没有可用的 10s')
  })

  it('three or more speakers keep the lead only', () => {
    const r = allocateAudioRefs(
      ['a', 'b', 'c'],
      [s('a', 10), s('b', 10), s('c', 10)],
      { importance: { a: 'lead', b: 'support', c: 'npc' } as never }
    )
    expect(r.clips).toHaveLength(1)
    expect(r.clips[0]!.character).toBe('a')
    expect(r.totalSec).toBe(10)
  })

  it('does not exceed 15s total', () => {
    const r = allocateAudioRefs(['a', 'b'], [s('a', 10), s('b', 10)], { maxTotalSec: 15 })
    expect(r.totalSec).toBeLessThanOrEqual(15)
    expect(r.clips).toHaveLength(1)
    expect(r.totalSec).toBe(10)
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

describe('三人及以上同框', () => {
  const samples = [
    { character: '甲', path: 'a', durationSec: 10, isLead: true },
    { character: '乙', path: 'b', durationSec: 5 },
    { character: '丙', path: 'c', durationSec: 5 }
  ]

  it('H3 只保主角 10s，配角不分配', () => {
    const r = allocateAudioRefs(['甲', '乙', '丙'], samples, { maxClips: 3, maxTotalSec: 15, perClipMax: 15 })
    expect(r.clips.map((c) => c.character)).toEqual(['甲'])
    expect(r.totalSec).toBe(10)
    expect(r.missing).toEqual(['乙', '丙'])
    expect(r.note).toContain('只给')
  })

  it('Seedance 2.5 三人同框也只保主角（用户规则优先于预算）', () => {
    const all = [
      { character: '甲', path: 'a', durationSec: 10, isLead: true },
      { character: '乙', path: 'b', durationSec: 10 },
      { character: '丙', path: 'c', durationSec: 10 }
    ]
    const r = allocateAudioRefs(['甲', '乙', '丙'], all, { maxClips: 10, maxTotalSec: 30, perClipMax: 30 })
    expect(r.clips).toHaveLength(1)
    expect(r.totalSec).toBe(10)
  })
})

describe('角色重要度', () => {
  it('多人群像里 NPC 不占音频预算', () => {
    const samples = [
      { character: '甲', path: 'a', durationSec: 10 },
      { character: '乙', path: 'b', durationSec: 5 },
      { character: '丙', path: 'c', durationSec: 5 }
    ]
    const r = allocateAudioRefs(['甲', '乙', '丙'], samples, {
      maxClips: 3,
      maxTotalSec: 15,
      perClipMax: 15,
      importance: { 甲: 'lead', 乙: 'support', 丙: 'npc' }
    })
    // 三人同框：只保主角，即使另有配角样本也不分配
    expect(r.clips.map((c) => c.character)).toEqual(['甲'])
    expect(r.totalSec).toBe(10)
  })

  it('单人 NPC 也不参与音色分配', () => {
    const r = allocateAudioRefs(['丙'], [{ character: '丙', path: 'c', durationSec: 10 }], {
      importance: { 丙: 'npc' }
    })
    expect(r.clips).toHaveLength(0)
  })
})
