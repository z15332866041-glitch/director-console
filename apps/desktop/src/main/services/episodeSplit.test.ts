import { describe, expect, it } from 'vitest'
import { chineseNumberToInt, detectEpisodeSections } from './scriptParser'

describe('detectEpisodeSections', () => {
  it('recognizes 第 1 集 / 第一集 / 第01集 / EP01 / 第 1 章', () => {
    const cases: { heading: string; no: number }[] = [
      { heading: '第 1 集', no: 1 },
      { heading: '第一集', no: 1 },
      { heading: '第01集', no: 1 },
      { heading: 'EP01', no: 1 },
      { heading: '第 1 章', no: 1 }
    ]
    for (const { heading, no } of cases) {
      const sections = detectEpisodeSections(`${heading}\n正文`)
      expect(sections, heading).toHaveLength(1)
      expect(sections[0]?.no, heading).toBe(no)
      expect(sections[0]?.text, heading).toContain('正文')
    }
  })

  it('splits three episodes and keeps the title line in the body', () => {
    const text = ['第1集 开端', '小明：走。', '第2集 对峙', '小明：别走。', '第3集 结局', '（空镜）'].join('\n')
    const sections = detectEpisodeSections(text)
    expect(sections.map((s) => s.no)).toEqual([1, 2, 3])
    expect(sections.map((s) => s.title)).toEqual(['第1集 开端', '第2集 对峙', '第3集 结局'])
    expect(sections[0]?.text.trim().startsWith('第1集 开端')).toBe(true)
    expect(sections[1]?.text).toContain('小明：别走。')
    expect(sections[2]?.text).toContain('（空镜）')
  })

  it('returns [] when there is no episode marker (single-episode import)', () => {
    expect(detectEpisodeSections('第1场 客厅\n小明：走。')).toEqual([])
    expect(detectEpisodeSections('只有正文\n第二行')).toEqual([])
  })

  it('does not create empty episodes', () => {
    const text = ['第1集 开端', '有内容', '第2集 空', '', '第3集 结局', '也有内容'].join('\n')
    const sections = detectEpisodeSections(text)
    expect(sections.map((s) => s.no)).toEqual([1, 3])
  })

  it('keeps the preamble before the first episode', () => {
    const text = ['人物表：小明、老王', '第1集 开端', '小明：走。'].join('\n')
    const sections = detectEpisodeSections(text)
    expect(sections).toHaveLength(1)
    expect(sections[0]?.text).toContain('人物表：小明、老王')
    expect(sections[0]?.text).toContain('第1集 开端')
  })

  it('merges duplicate episode numbers instead of dropping content', () => {
    const text = ['第1集 第一次', '甲', '第1集 又一段', '乙'].join('\n')
    const sections = detectEpisodeSections(text)
    expect(sections).toHaveLength(1)
    expect(sections[0]?.no).toBe(1)
    expect(sections[0]?.text).toContain('甲')
    expect(sections[0]?.text).toContain('乙')
  })

  it('does not mistake prose starting with 第1集 or scene headings', () => {
    expect(detectEpisodeSections('第1集里他走了出去')).toEqual([])
    expect(detectEpisodeSections('第1场 客厅\n小明：走。')).toEqual([])
    expect(detectEpisodeSections('EPISODE')).toEqual([])
  })

  it('converts Chinese numerals', () => {
    expect(chineseNumberToInt('一')).toBe(1)
    expect(chineseNumberToInt('十')).toBe(10)
    expect(chineseNumberToInt('十二')).toBe(12)
    expect(chineseNumberToInt('二十')).toBe(20)
    expect(chineseNumberToInt('一百零一')).toBe(101)
    expect(chineseNumberToInt('03')).toBe(3)
    expect(chineseNumberToInt('甲')).toBeNull()
  })
})
