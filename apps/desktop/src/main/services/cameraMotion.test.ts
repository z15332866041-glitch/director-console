import { describe, expect, it } from 'vitest'
import { cameraAmplitude, cameraSpeed, cameraThreePiece, cameraType } from './cameraMotion'

describe('cameraMotion / cameraType', () => {
  it('maps every supported Chinese camera word to the English enum', () => {
    expect(cameraType('固定')).toBe('fixed camera')
    expect(cameraType('正面固定')).toBe('fixed camera')
    expect(cameraType('推')).toBe('pushes in')
    expect(cameraType('推近')).toBe('pushes in')
    expect(cameraType('拉')).toBe('pulls back')
    expect(cameraType('后拉')).toBe('pulls back')
    expect(cameraType('左移')).toBe('trucks left')
    expect(cameraType('左摇')).toBe('trucks left')
    expect(cameraType('右移')).toBe('trucks right')
    expect(cameraType('右摇')).toBe('trucks right')
    expect(cameraType('跟拍')).toBe('tracks forward')
    expect(cameraType('后退跟')).toBe('tracks backward')
    expect(cameraType('摇左')).toBe('pans left')
    expect(cameraType('摇右')).toBe('pans right')
    expect(cameraType('俯')).toBe('tilts down')
    expect(cameraType('轻微下摇')).toBe('tilts down')
    expect(cameraType('前半段轻微下摇，后半段固定收尾')).toBe('tilts down')
    expect(cameraType('仰')).toBe('tilts up')
    expect(cameraType('轻微上摇')).toBe('tilts up')
  })

  it('falls back to fixed camera for unknown or empty input', () => {
    expect(cameraType('环绕')).toBe('fixed camera')
    expect(cameraType('')).toBe('fixed camera')
    expect(cameraType(null)).toBe('fixed camera')
  })
})

describe('cameraMotion / amplitude & speed', () => {
  it('parses speed: 缓/慢 -> slow, 快/急 -> fast, else medium', () => {
    expect(cameraSpeed('缓慢推近')).toBe('slow')
    expect(cameraSpeed('慢慢拉远')).toBe('slow')
    expect(cameraSpeed('快速推近')).toBe('fast')
    expect(cameraSpeed('急促右摇')).toBe('fast')
    expect(cameraSpeed('推近')).toBe('medium')
    expect(cameraSpeed(null)).toBe('medium')
  })

  it('parses amplitude: 小/小幅/微 -> small, 大/大幅 -> medium (capped), else medium default', () => {
    expect(cameraAmplitude('小幅推近')).toBe('small')
    expect(cameraAmplitude('微推')).toBe('small')
    expect(cameraAmplitude('大幅推近')).toBe('medium')
    expect(cameraAmplitude('大推')).toBe('medium')
    expect(cameraAmplitude('推近')).toBe('medium')
    expect(cameraAmplitude(null)).toBe('medium')
  })
})

describe('cameraMotion / cameraThreePiece', () => {
  it('emits the three-piece mark with default medium amplitude and medium speed', () => {
    expect(cameraThreePiece('推近')).toBe('pushes in with medium amplitude at medium speed')
    expect(cameraThreePiece(null)).toBe('fixed camera')
  })

  it('emits amplitude/speed variants', () => {
    expect(cameraThreePiece('小幅缓慢推近')).toBe('pushes in with small amplitude at slow speed')
    expect(cameraThreePiece('大幅快速右摇')).toBe('trucks right with medium amplitude at fast speed')
    expect(cameraThreePiece('急推')).toBe('pushes in with medium amplitude at fast speed')
  })

  it('keeps fixed camera bare', () => {
    expect(cameraThreePiece('正面固定')).toBe('fixed camera')
    expect(cameraThreePiece('固定')).toBe('fixed camera')
  })
})
