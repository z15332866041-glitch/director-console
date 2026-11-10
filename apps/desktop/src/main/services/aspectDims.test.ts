import { describe, expect, it } from 'vitest'
import { aspectDims } from './runninghubExecutor'

describe('aspectDims', () => {
  it('16:9 / 9:16 / 21:9 保持比例并取 32 倍数', () => {
    expect(aspectDims('16:9')).toEqual({ width: 1312, height: 736 })
    expect(aspectDims('9:16')).toEqual({ width: 416, height: 736 })
    expect(aspectDims('21:9')).toEqual({ width: 1728, height: 736 })
    expect(aspectDims('3:4')).toEqual({ width: 544, height: 736 })
  })

  it('非法比例回退 16:9', () => {
    expect(aspectDims('')).toEqual(aspectDims('16:9'))
    expect(aspectDims('abc')).toEqual(aspectDims('16:9'))
  })
})
