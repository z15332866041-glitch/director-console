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

describe('normalizeChinese 真实语料数字形态', () => {
  const pairs: [string, string][] = [
    ['五年前我们三个人', '5年前我们3个人'],
    ['二〇二一年七月', '2021年7月'],
    ['两千一百平的场子', '2100平的场子'],
    ['第十三家了', '第13家了'],
    ['二十多家企业', '20多家企业'],
    ['十年了', '10年了']
  ]
  it.each(pairs)('%s == %s', (cn, ar) => {
    expect(normalizeChinese(cn)).toBe(normalizeChinese(ar))
  })
})
