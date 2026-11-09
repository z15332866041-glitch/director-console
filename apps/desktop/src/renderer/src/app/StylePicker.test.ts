import { describe, expect, it } from 'vitest'
import { filterStyles } from './StylePicker'

const ITEMS = [
  { id: 'a', label: '古偶柔光滤镜风', category: 'live' as const, prompt: 'p1' },
  { id: 'b', label: '国漫二次元常用风格', category: '2d' as const, prompt: 'p2' },
  { id: 'c', label: '3D中国奇幻动画风', category: '3d' as const, prompt: 'p3' }
]

describe('filterStyles', () => {
  it('按分类过滤', () => {
    expect(filterStyles(ITEMS, 'live', '', []).map((i) => i.id)).toEqual(['a'])
    expect(filterStyles(ITEMS, '2d', '', []).map((i) => i.id)).toEqual(['b'])
    expect(filterStyles(ITEMS, '3d', '', []).map((i) => i.id)).toEqual(['c'])
  })

  it('收藏分组只看收藏项', () => {
    expect(filterStyles(ITEMS, 'fav', '', ['a', 'c']).map((i) => i.id)).toEqual(['a', 'c'])
    expect(filterStyles(ITEMS, 'fav', '', [])).toEqual([])
  })

  it('搜索在分类内叠加，收藏内也能搜', () => {
    expect(filterStyles(ITEMS, '2d', '国漫', []).map((i) => i.id)).toEqual(['b'])
    expect(filterStyles(ITEMS, '2d', '古偶', [])).toEqual([])
    expect(filterStyles(ITEMS, 'fav', '3d', ['a', 'c']).map((i) => i.id)).toEqual(['c'])
  })
})
