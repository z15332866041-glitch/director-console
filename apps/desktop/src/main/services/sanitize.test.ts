import { describe, expect, it } from 'vitest'
import { sanitizeForExport, sanitizeText } from './sanitize'

describe('sanitizeForExport', () => {
  it('removes nested secrets and masks values', () => {
    const out = sanitizeForExport({
      provider: { apiKey: 'sk-abcdefgh', token: 't' },
      note: 'Bearer abc.def',
      items: ['sk-12345678']
    }) as { provider: { apiKey: string; token: string }; note: string; items: string[] }
    expect(out.provider.apiKey).toBe('***')
    expect(out.provider.token).toBe('***')
    expect(out.note).not.toContain('abc.def')
    expect(out.items[0]).toBe('***')
  })

  it('masks text', () => {
    expect(sanitizeText('C:\\Users\\user\\x')).not.toContain('Administrator')
  })
})
