import { describe, expect, it } from 'vitest'
import { diffLines } from './diff'

describe('diffLines', () => {
  it('marks unchanged lines', () => {
    expect(diffLines('a\nb', 'a\nb')).toEqual([
      { type: 'same', text: 'a' },
      { type: 'same', text: 'b' }
    ])
  })

  it('marks add and delete', () => {
    const d = diffLines('a\nb', 'a\nc')
    expect(d).toContainEqual({ type: 'del', text: 'b' })
    expect(d).toContainEqual({ type: 'add', text: 'c' })
  })

  it('handles empty sides', () => {
    expect(diffLines('', 'x')).toEqual([{ type: 'add', text: 'x' }])
    expect(diffLines('x', '')).toEqual([{ type: 'del', text: 'x' }])
  })
})
