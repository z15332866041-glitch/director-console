import { describe, expect, it } from 'vitest'
import { baseName, formatBytes, formatDuration } from './format'

describe('formatDuration', () => {
  it('以秒显示短时长', () => {
    expect(formatDuration(12.4)).toBe('12s')
    expect(formatDuration(5)).toBe('5s')
  })

  it('超过一分钟用 m:ss', () => {
    expect(formatDuration(75)).toBe('1:15')
    expect(formatDuration(120)).toBe('2:00')
  })

  it('拿不到时长时显示占位符', () => {
    expect(formatDuration(null)).toBe('—')
    expect(formatDuration(undefined)).toBe('—')
    expect(formatDuration(0)).toBe('—')
    expect(formatDuration(Number.NaN)).toBe('—')
    expect(formatDuration(Infinity)).toBe('—')
  })
})

describe('formatBytes', () => {
  it('按量级换单位', () => {
    expect(formatBytes(512)).toBe('512B')
    expect(formatBytes(2048)).toBe('2.0KB')
    expect(formatBytes(1.8 * 1024 * 1024)).toBe('1.8MB')
    expect(formatBytes(null)).toBe('—')
  })
})

describe('baseName', () => {
  it('取 POSIX / Windows 路径末段', () => {
    expect(baseName('生成/段01/段01-V1.mp4')).toBe('段01-V1.mp4')
    expect(baseName('生成\\段01\\段01-V1.mp4')).toBe('段01-V1.mp4')
    expect(baseName(null)).toBe('—')
  })
})
