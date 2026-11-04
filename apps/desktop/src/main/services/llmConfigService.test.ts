import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createLlmConfigService } from './llmConfigService'
import type { CryptoPort } from './secretService'

function svc() {
  const dir = mkdtempSync(join(tmpdir(), 'dc-llmcfg-'))
  return createLlmConfigService({ filePath: join(dir, 'llm.json') })
}

describe('llmConfigService', () => {
  it('returns defaults when missing', () => {
    const c = svc().get()
    expect(c.baseUrl).toContain('http')
    expect(c.model.length).toBeGreaterThan(0)
  })

  it('persists provider/baseUrl/model', () => {
    const s = svc()
    s.set({ provider: 'agnes', baseUrl: 'https://api.agnes-ai.cn/v1', model: 'agnes-llm' })
    const c = s.get()
    expect(c.provider).toBe('agnes')
    expect(c.model).toBe('agnes-llm')
  })

  it('encrypts extra headers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-llmcfg-'))
    const crypto: CryptoPort = {
      available: () => true,
      encrypt: (s) => Buffer.from(`enc:${s}`).toString('base64'),
      decrypt: (c) => Buffer.from(c, 'base64').toString().replace(/^enc:/, '')
    }
    const s = createLlmConfigService({ filePath: join(dir, 'llm.json'), crypto })
    s.set({ headers: { 'x-opencode-go': 'v1' } })
    expect(s.get().headers['x-opencode-go']).toBe('v1')
  })

  it('rejects bad baseUrl', () => {
    expect(() => svc().set({ baseUrl: 'ftp://x' })).toThrowError(/http/)
  })
})
