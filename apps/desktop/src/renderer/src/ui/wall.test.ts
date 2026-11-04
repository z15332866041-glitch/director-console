import { describe, expect, it } from 'vitest'
import { clampPage, pageCount, pageSlice, pageTokens } from './wall'

describe('pageCount', () => {
  it('按每页数量算页数', () => {
    expect(pageCount(156, 20)).toBe(8)
    expect(pageCount(156, 12)).toBe(13)
    expect(pageCount(156, 40)).toBe(4)
    expect(pageCount(20, 20)).toBe(1)
  })

  it('空列表和非法参数兜底为 1 页', () => {
    expect(pageCount(0, 20)).toBe(1)
    expect(pageCount(10, 0)).toBe(1)
  })
})

describe('clampPage / pageSlice', () => {
  it('页码越界时夹到合法范围', () => {
    expect(clampPage(0, 8)).toBe(1)
    expect(clampPage(99, 8)).toBe(8)
    expect(clampPage(Number.NaN, 8)).toBe(1)
  })

  it('取当前页数据', () => {
    const items = Array.from({ length: 156 }, (_, i) => i + 1)
    expect(pageSlice(items, 1, 20)).toHaveLength(20)
    expect(pageSlice(items, 1, 20)[0]).toBe(1)
    expect(pageSlice(items, 8, 20)[0]).toBe(141)
    expect(pageSlice(items, 8, 20)).toHaveLength(16)
  })

  it('页码越界时按夹取后的页取数据', () => {
    const items = Array.from({ length: 156 }, (_, i) => i + 1)
    expect(pageSlice(items, 99, 20)[0]).toBe(141)
  })
})

describe('pageTokens', () => {
  it('首尾 + 当前页 ±2，中间用 gap 省略', () => {
    expect(pageTokens(1, 8)).toEqual([1, 2, 3, 'gap', 8])
    expect(pageTokens(5, 8)).toEqual([1, 'gap', 3, 4, 5, 6, 7, 8])
    expect(pageTokens(8, 8)).toEqual([1, 'gap', 6, 7, 8])
  })

  it('页数很小时不产生 gap', () => {
    expect(pageTokens(1, 1)).toEqual([1])
    expect(pageTokens(2, 3)).toEqual([1, 2, 3])
  })
})
