import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { runHandler } from './router'

describe('runHandler', () => {
  const schema = z.object({ n: z.number().int() })

  it('returns validation error for bad input', async () => {
    const r = await runHandler('t', schema, (x) => x.n * 2, { n: 'x' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('VALIDATION')
  })

  it('wraps thrown errors', async () => {
    const r = await runHandler('t', schema, () => {
      throw new Error('boom')
    }, { n: 1 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('UNEXPECTED')
  })

  it('returns ok data', async () => {
    const r = await runHandler('t', schema, (x) => x.n + 1, { n: 1 })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data).toBe(2)
  })
})
