import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSecretService } from './secretService'
import type { CryptoPort } from './secretService'

const fakeCrypto: CryptoPort = {
  available: () => true,
  encrypt: (s) => Buffer.from(`enc:${s}`).toString('base64'),
  decrypt: (c) => Buffer.from(c, 'base64').toString().replace(/^enc:/, '')
}

function makeService() {
  const dir = mkdtempSync(join(tmpdir(), 'dc-secret-'))
  return { svc: createSecretService({ filePath: join(dir, 'secrets.json'), crypto: fakeCrypto }), dir }
}

describe('secretService', () => {
  it('stores ciphertext and lists tail4', () => {
    const { svc, dir } = makeService()
    const info = svc.set('openai', 'sk-1234567890abcd')
    expect(info.tail4).toBe('abcd')
    const raw = readFileSync(join(dir, 'secrets.json'), 'utf-8')
    expect(raw).not.toContain('sk-1234567890abcd')
    expect(svc.get('openai')).toBe('sk-1234567890abcd')
  })

  it('removes and reports has', () => {
    const { svc } = makeService()
    svc.set('agnes', 'agnes-key-1234')
    expect(svc.has('agnes')).toBe(true)
    svc.remove('agnes')
    expect(svc.has('agnes')).toBe(false)
  })

  it('refuses when encryption unavailable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-secret-'))
    const svc = createSecretService({
      filePath: join(dir, 'secrets.json'),
      crypto: { ...fakeCrypto, available: () => false }
    })
    expect(() => svc.set('openai', 'sk-12345678')).toThrowError(/系统加密不可用/)
  })

  it('rejects bad key format', () => {
    const { svc } = makeService()
    expect(() => svc.set('openai', 'short')).toThrowError(/长度/)
    expect(() => svc.set('openai', 'has space in key')).toThrowError(/空白/)
  })

  it('tolerates corrupt file', () => {
    const { svc, dir } = makeService()
    writeFileSync(join(dir, 'secrets.json'), 'not-json', 'utf-8')
    expect(svc.list()).toEqual([])
    svc.set('openai', 'sk-abcdefgh')
    expect(svc.get('openai')).toBe('sk-abcdefgh')
  })

  it('returns test message when probe not wired', async () => {
    const { svc } = makeService()
    svc.set('openai', 'sk-abcdefgh')
    const r = await svc.test('openai')
    expect(r.ok).toBe(false)
    expect(r.message).toContain('没有可用的在线连通性测试')
  })
})
