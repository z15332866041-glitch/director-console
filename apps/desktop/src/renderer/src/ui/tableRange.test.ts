import { describe, expect, it } from 'vitest'
import { visibleRange } from './Table'

describe('virtual list range', () => {
  it('renders a bounded window for 1000 rows', () => {
    const r = visibleRange(0, 36, 460, 6, 1000)
    expect(r.start).toBe(0)
    expect(r.end).toBeLessThan(30)
  })

  it('follows scroll offset', () => {
    const r = visibleRange(3600, 36, 460, 6, 1000)
    expect(r.start).toBe(94)
    expect(r.end - r.start).toBeLessThan(30)
  })

  it('clamps at the end', () => {
    const r = visibleRange(99999, 36, 460, 6, 1000)
    expect(r.end).toBe(1000)
    expect(r.start).toBeLessThan(1000)
  })
})
