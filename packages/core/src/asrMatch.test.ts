import { describe, expect, it } from 'vitest'
import { matchDialogue, normalizeChinese } from './asrMatch'

describe('normalizeChinese', () => {
  it('strips punctuation and converts numerals', () => {
    expect(normalizeChinese('一百二十三个。')).toBe('123个')
    expect(normalizeChinese('他说：“走！”')).toBe('他说走')
    expect(normalizeChinese('２０２６年')).toBe('2026年')
  })
})

describe('matchDialogue', () => {
  const expected = [
    { id: 'd1', speaker: '小明', text: '走。' },
    { id: 'd2', speaker: '小红', text: '等一下' }
  ]

  it('matches exact and punctuation variants', () => {
    const r = matchDialogue(expected, [{ text: '小明：走！' }, { text: '小红 等一下' }])
    expect(r.matched).toHaveLength(2)
    expect(r.coverage).toBe(1)
  })

  it('reports missing and mismatched', () => {
    const r = matchDialogue(expected, [{ text: '走' }, { text: '等一吓' }])
    expect(r.matched).toHaveLength(1)
    expect(r.mismatched).toHaveLength(1)
    expect(r.mismatched[0]?.candidate).toContain('等一吓')
  })

  it('reports missing when nothing similar', () => {
    const r = matchDialogue([{ id: 'd3', speaker: '甲', text: '完全不同的台词' }], [{ text: '走' }])
    expect(r.missing).toHaveLength(1)
    expect(r.coverage).toBe(0)
  })

  it('reports extra transcript lines', () => {
    const r = matchDialogue([{ id: 'd1', speaker: '小明', text: '走' }], [{ text: '走' }, { text: '旁白多出来的' }])
    expect(r.extra).toHaveLength(1)
  })
})
