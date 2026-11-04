import { describe, expect, it } from 'vitest'
import { barHeight, donutArcs, formatAmount, formatPct, formatSec, labelStep, niceMax } from './chartMath'

describe('niceMax', () => {
  it('按 1/2/5 × 10^n 向上取整', () => {
    expect(niceMax([0])).toBe(1)
    expect(niceMax([3])).toBe(5)
    expect(niceMax([7])).toBe(10)
    expect(niceMax([12])).toBe(20)
    expect(niceMax([39, 12])).toBe(50)
    expect(niceMax([156])).toBe(200)
  })

  it('忽略 0 / 负数 / NaN', () => {
    expect(niceMax([0, -3, Number.NaN, 4])).toBe(5)
  })
})

describe('barHeight', () => {
  it('0 值不画柱，非 0 值至少 2px', () => {
    expect(barHeight(0, 20, 100)).toBe(0)
    expect(barHeight(0.1, 200, 100)).toBe(2)
    expect(barHeight(10, 20, 100)).toBe(50)
  })

  it('小于最小可见高度时也不溢出', () => {
    expect(barHeight(1, 1, 0)).toBe(0)
  })
})

describe('donutArcs', () => {
  it('按占比切弧长，offset 依次累加', () => {
    const [a, b] = donutArcs([1, 3], 400)
    expect(a?.percent).toBe(25)
    expect(b?.percent).toBe(75)
    expect(a?.length).toBeCloseTo(100, 5)
    expect(b?.length).toBeCloseTo(300, 5)
    expect(a?.offset).toBe(-0)
    expect(b?.offset).toBeCloseTo(-100, 5)
  })

  it('全 0 时每段长度 0 且不会 NaN', () => {
    const arcs = donutArcs([0, 0, 0], 100)
    expect(arcs.every((a) => a.length === 0 && a.percent === 0)).toBe(true)
  })

  it('长度总和等于周长', () => {
    const c = 2 * Math.PI * 42
    const arcs = donutArcs([12, 5, 3], c)
    expect(arcs.reduce((s, a) => s + a.length, 0)).toBeCloseTo(c, 6)
  })
})

describe('formatPct / formatAmount / formatSec / labelStep', () => {
  it('百分比整数不带小数，超出范围钳制', () => {
    expect(formatPct(38.4)).toBe('38.4%')
    expect(formatPct(38)).toBe('38%')
    expect(formatPct(-5)).toBe('0%')
    expect(formatPct(140)).toBe('100%')
  })

  it('金额带单位', () => {
    expect(formatAmount(12, '积分')).toBe('12 积分')
    expect(formatAmount(1.235, '积分')).toBe('1.24 积分')
    expect(formatAmount(0, '积分')).toBe('0 积分')
    expect(formatAmount(Number.NaN)).toBe('0')
  })

  it('时长展示', () => {
    expect(formatSec(0)).toBe('—')
    expect(formatSec(4.25)).toBe('4.3s')
    expect(formatSec(12.4)).toBe('12s')
    expect(formatSec(75)).toBe('1:15')
  })

  it('横轴标签抽样', () => {
    expect(labelStep(8)).toBe(1)
    expect(labelStep(39)).toBe(4)
    expect(labelStep(156)).toBe(13)
  })
})
