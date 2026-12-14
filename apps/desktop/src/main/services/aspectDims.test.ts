import { describe, expect, it } from 'vitest'
import { aspectDims } from './runninghubExecutor'

describe('aspectDims', () => {
  it('常用画幅给标准 768p/720p 分辨率', () => {
    expect(aspectDims('16:9')).toEqual({ width: 1344, height: 768 })
    expect(aspectDims('9:16')).toEqual({ width: 768, height: 1344 })
    expect(aspectDims('21:9')).toEqual({ width: 1680, height: 720 })
    expect(aspectDims('3:4')).toEqual({ width: 720, height: 960 })
    expect(aspectDims('4:3')).toEqual({ width: 960, height: 720 })
    expect(aspectDims('1:1')).toEqual({ width: 768, height: 768 })
  })

  it('未知比例按公式兜底并取 32 倍数', () => {
    const dims = aspectDims('5:4')
    expect(dims.height % 32).toBe(0)
    expect(dims.width % 32).toBe(0)
  })

  it('非法比例回退 16:9', () => {
    expect(aspectDims('')).toEqual(aspectDims('16:9'))
    expect(aspectDims('abc')).toEqual(aspectDims('16:9'))
  })
})
