import { describe, expect, it, vi } from 'vitest'
import { openExternalSchema, openExternalUrl } from './app'

describe('openExternalUrl & openExternalSchema', () => {
  it('allows http and https URLs', async () => {
    const opener = vi.fn(async () => {})
    await openExternalUrl('https://example.com/docs?q=1', opener)
    await openExternalUrl('http://localhost:3000/test', opener)
    expect(opener).toHaveBeenCalledTimes(2)
    expect(opener).toHaveBeenNthCalledWith(1, 'https://example.com/docs?q=1')
    expect(opener).toHaveBeenNthCalledWith(2, 'http://localhost:3000/test')
    expect(openExternalSchema.safeParse({ url: 'https://example.com' }).success).toBe(true)
    expect(openExternalSchema.safeParse({ url: 'http://example.com' }).success).toBe(true)
  })

  it('rejects file:, javascript:, and invalid URLs', async () => {
    const opener = vi.fn(async () => {})
    for (const bad of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,hi', 'not-a-url']) {
      await expect(openExternalUrl(bad, opener)).rejects.toThrowError(/http\/https/)
      expect(openExternalSchema.safeParse({ url: bad }).success).toBe(false)
    }
    expect(opener).not.toHaveBeenCalled()
  })
})
