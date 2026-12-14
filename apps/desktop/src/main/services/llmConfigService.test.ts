import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findImageProvider } from '@dc/adapters'
import { createLlmConfigService } from './llmConfigService'
import type { CryptoPort } from './secretService'

function svc() {
  const dir = mkdtempSync(join(tmpdir(), 'dc-llmcfg-'))
  return createLlmConfigService({ filePath: join(dir, 'llm.json') })
}

function svcAt() {
  const dir = mkdtempSync(join(tmpdir(), 'dc-llmcfg-'))
  const filePath = join(dir, 'llm.json')
  return { filePath, service: createLlmConfigService({ filePath }) }
}

const crypto: CryptoPort = {
  available: () => true,
  encrypt: (s) => Buffer.from(`enc:${s}`).toString('base64'),
  decrypt: (c) => Buffer.from(c, 'base64').toString().replace(/^enc:/, '')
}

describe('llmConfigService', () => {
  it('returns defaults when missing', () => {
    const c = svc().get()
    expect(c.baseUrl).toContain('http')
    expect(c.model.length).toBeGreaterThan(0)
  })

  it('defaults image/video providers from the registry', () => {
    const c = svc().get()
    expect(c.imageProvider).toBe('agnes')
    expect(c.imageBaseUrl).toContain('https://')
    expect(c.imageModel.length).toBeGreaterThan(0)
    expect(c.imageHeaders).toEqual({})
    expect(c.videoProvider).toBe('runninghub')
    expect(c.videoBaseUrl).toContain('https://')
    expect(c.videoHeaders).toEqual({})
    expect(c.imageKeyProvider).toBeUndefined()
    expect(c.videoKeyProvider).toBeUndefined()
  })

  it('persists provider/baseUrl/model', () => {
    const s = svc()
    s.set({ provider: 'agnes', baseUrl: 'https://api.agnes-ai.cn/v1', model: 'agnes-llm' })
    const c = s.get()
    expect(c.provider).toBe('agnes')
    expect(c.model).toBe('agnes-llm')
  })

  it('persists image/video provider settings across reload', () => {
    const { filePath, service } = svcAt()
    service.set({
      imageProvider: 'openai-images',
      imageBaseUrl: 'https://img.mock.local/v1',
      imageModel: 'img-model',
      imageKeyProvider: 'openai',
      videoBaseUrl: 'https://video.mock.local',
      videoKeyProvider: 'runninghub'
    })
    const reloaded = createLlmConfigService({ filePath }).get()
    expect(reloaded.imageProvider).toBe('openai-images')
    expect(reloaded.imageBaseUrl).toBe('https://img.mock.local/v1')
    expect(reloaded.imageModel).toBe('img-model')
    expect(reloaded.imageKeyProvider).toBe('openai')
    expect(reloaded.videoBaseUrl).toBe('https://video.mock.local')
    expect(reloaded.videoKeyProvider).toBe('runninghub')
  })

  it('reads legacy config without the new provider fields', () => {
    const { filePath, service } = svcAt()
    writeFileSync(
      filePath,
      JSON.stringify({
        provider: 'agnes',
        baseUrl: 'https://legacy.local/v1',
        model: 'legacy',
        proxy: '',
        imageModel: 'old-img',
        imageBaseUrl: 'https://old-img.local/v1',
        videoBaseUrl: 'https://old-video.local',
        headersCipher: null
      }),
      'utf-8'
    )
    const c = service.get()
    expect(c.provider).toBe('agnes')
    expect(c.model).toBe('legacy')
    expect(c.imageProvider).toBe('agnes')
    expect(c.imageModel).toBe('old-img')
    expect(c.imageBaseUrl).toBe('https://old-img.local/v1')
    expect(c.videoProvider).toBe('runninghub')
    expect(c.videoBaseUrl).toBe('https://old-video.local')
    expect(c.imageKeyProvider).toBeUndefined()
    expect(c.videoKeyProvider).toBeUndefined()
  })

  it('fills registry defaults when legacy config left provider urls empty', () => {
    const { filePath, service } = svcAt()
    writeFileSync(
      filePath,
      JSON.stringify({ provider: 'openai', baseUrl: 'https://legacy.local/v1', model: 'x', imageModel: '', imageBaseUrl: '', videoBaseUrl: '' }),
      'utf-8'
    )
    const c = service.get()
    expect(c.imageBaseUrl).toBe(findImageProvider('agnes').defaultBaseUrl)
    expect(c.imageModel).toBe(findImageProvider('agnes').defaultModel)
    expect(c.videoBaseUrl).toContain('https://')
  })

  it('switching image provider resets url/model to the registry defaults', () => {
    const s = svc()
    const next = findImageProvider('openai-images')
    const saved = s.set({ imageProvider: 'openai-images' })
    expect(saved.imageBaseUrl).toBe(next.defaultBaseUrl)
    expect(saved.imageModel).toBe(next.defaultModel)
  })

  it('defaults the audio provider to minimax-cn from the registry', () => {
    const c = svc().get()
    expect(c.audioProvider).toBe('minimax-cn')
    expect(c.audioBaseUrl).toBe('https://api.minimaxi.com/v1')
  })

  it('persists audio provider settings and resets the base url on region switch', () => {
    const { filePath, service } = svcAt()
    service.set({ audioProvider: 'minimax-cn' })
    expect(service.get().audioBaseUrl).toBe('https://api.minimaxi.com/v1')
    service.set({ audioBaseUrl: 'https://custom-audio.mock.local/v1' })
    const reloaded = createLlmConfigService({ filePath }).get()
    expect(reloaded.audioProvider).toBe('minimax-cn')
    expect(reloaded.audioBaseUrl).toBe('https://custom-audio.mock.local/v1')
    expect(() => service.set({ audioProvider: 'nope' })).toThrowError(/未知的音色设计供应商/)
    expect(() => service.set({ audioBaseUrl: 'ftp://x' })).toThrowError(/http/)
  })

  it('encrypts extra headers', () => {
    const { filePath } = svcAt()
    const s = createLlmConfigService({ filePath, crypto })
    s.set({ headers: { 'x-opencode-go': 'v1' } })
    expect(s.get().headers['x-opencode-go']).toBe('v1')
  })

  it('encrypts image/video headers and never writes them as plaintext', () => {
    const { filePath } = svcAt()
    const s = createLlmConfigService({ filePath, crypto })
    s.set({ imageHeaders: { 'x-img': '1' }, videoHeaders: { 'x-vid': '2' } })
    expect(s.get().imageHeaders['x-img']).toBe('1')
    expect(s.get().videoHeaders['x-vid']).toBe('2')
    const raw = readFileSync(filePath, 'utf-8')
    expect(raw.includes('x-img')).toBe(false)
    expect(raw.includes('x-vid')).toBe(false)
  })

  it('rejects bad baseUrl', () => {
    expect(() => svc().set({ baseUrl: 'ftp://x' })).toThrowError(/http/)
  })

  it('rejects bad image/video base urls', () => {
    expect(() => svc().set({ imageBaseUrl: 'ftp://x' })).toThrowError(/http/)
    expect(() => svc().set({ videoBaseUrl: 'ftp://x' })).toThrowError(/http/)
  })

  it('rejects unknown providers instead of silently falling back', () => {
    expect(() => svc().set({ imageProvider: 'nope' })).toThrowError(/未知的生图供应商/)
    expect(() => svc().set({ videoProvider: 'nope' })).toThrowError(/未知的生视频供应商/)
  })

  it('defaults and persists RunningHub instanceType and dynamic prune flag', () => {
    const { filePath, service } = svcAt()
    expect(service.get().videoInstanceType).toBe('plus')
    expect(service.get().videoDynamicPruneSlots).toBe(true)
    service.set({ videoInstanceType: 'default', videoDynamicPruneSlots: false })
    const reloaded = createLlmConfigService({ filePath }).get()
    expect(reloaded.videoInstanceType).toBe('default')
    expect(reloaded.videoDynamicPruneSlots).toBe(false)
  })
})
