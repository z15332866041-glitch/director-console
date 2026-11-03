import { describe, expect, it } from 'vitest'
import { detectTextViolations } from './ocrDetect'

const frame = (boxes: { text: string; y: number; confidence?: number }[]) => ({
  width: 1920,
  height: 1080,
  time: 1.5,
  boxes: boxes.map((b, i) => ({ ...b, x: 100 + i * 10, width: 400, height: 60 }))
})

describe('detectTextViolations', () => {
  it('flags bottom-band text as subtitle', () => {
    const r = detectTextViolations([frame([{ text: '字幕', y: 1000 }])])
    expect(r.subtitleCount).toBe(1)
    expect(r.events[0]?.kind).toBe('subtitle')
    expect(r.events[0]?.time).toBe(1.5)
  })

  it('flags elsewhere as overlay', () => {
    const r = detectTextViolations([frame([{ text: '水印', y: 100 }])])
    expect(r.overlayCount).toBe(1)
  })

  it('ignores low confidence and empty text', () => {
    const r = detectTextViolations([frame([{ text: '噪声', y: 1000, confidence: 0.2 }, { text: '  ', y: 1000 }])])
    expect(r.events).toHaveLength(0)
  })

  it('handles empty frames', () => {
    const r = detectTextViolations([])
    expect(r.events).toEqual([])
  })
})
