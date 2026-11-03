import { describe, expect, it } from 'vitest'
import { renderPrompt } from './prompt'

describe('renderPrompt', () => {
  it('replaces variables', () => {
    const r = renderPrompt('时长 {{durationSec}}s / 内容 {{contentSec}}s', { durationSec: '15', contentSec: '14.08' })
    expect(r.text).toBe('时长 15s / 内容 14.08s')
    expect(r.missing).toEqual([])
  })

  it('reports missing variables and keeps placeholder', () => {
    const r = renderPrompt('{{a}} {{b}}', { a: '1' })
    expect(r.text).toBe('1 {{b}}')
    expect(r.missing).toEqual(['b'])
  })

  it('allows empty string as an explicit value', () => {
    const r = renderPrompt('[{{notes}}]', { notes: '' })
    expect(r.text).toBe('[]')
    expect(r.missing).toEqual([])
  })
})
