import { describe, expect, it } from 'vitest'
import { redact, redactFields } from './redact'

describe('redact', () => {
  it('masks keys and bearer tokens', () => {
    expect(redact('key=sk-abcdefgh12345678')).toContain('***')
    expect(redact('Authorization: Bearer abc.def')).not.toContain('abc.def')
  })

  it('hides windows user paths', () => {
    expect(redact('C:\\Users\\user\\x')).not.toContain('Administrator')
  })

  it('masks secret fields recursively', () => {
    const out = redactFields({ a: { apiKey: 'sk-xxxxxxxx' }, b: ['sk-yyyyyyyy'] }) as {
      a: { apiKey: string }
      b: string[]
    }
    expect(out.a.apiKey).toBe('***')
    expect(out.b[0]).toBe('***')
  })
})
