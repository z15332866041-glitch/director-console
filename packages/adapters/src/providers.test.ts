import { describe, expect, it } from 'vitest'
import {
  DEFAULT_IMAGE_PROVIDER_ID,
  DEFAULT_VIDEO_PROVIDER_ID,
  IMAGE_PROVIDERS,
  VIDEO_PROVIDERS,
  createImageProvider,
  createVideoProvider,
  findImageProvider,
  findVideoProvider,
  imageKeyProviders,
  keyProviderLabel,
  providerCatalog,
  videoKeyProviders
} from './providers'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('provider registry', () => {
  it('exposes the default providers with registry defaults', () => {
    const image = findImageProvider(DEFAULT_IMAGE_PROVIDER_ID)
    expect(image.label.length).toBeGreaterThan(0)
    expect(image.defaultBaseUrl).toMatch(/^https:\/\//)
    expect(image.defaultModel.length).toBeGreaterThan(0)
    const video = findVideoProvider(DEFAULT_VIDEO_PROVIDER_ID)
    expect(video.defaultBaseUrl).toMatch(/^https:\/\//)
    expect(video.protocol).toBe('runninghub')
  })

  it('falls back to the first entry for unknown ids', () => {
    expect(findImageProvider('nope').id).toBe(IMAGE_PROVIDERS[0]!.id)
    expect(findVideoProvider(undefined).id).toBe(VIDEO_PROVIDERS[0]!.id)
  })

  it('only falls back to other key providers when no explicit one is configured', () => {
    const agnes = findImageProvider('agnes')
    expect(imageKeyProviders(agnes)).toEqual([agnes.keyProvider, ...agnes.keyFallbacks])
    expect(imageKeyProviders(agnes, 'openai')).toEqual(['openai'])
    const runninghub = findVideoProvider('runninghub')
    expect(videoKeyProviders(runninghub)).toEqual(['runninghub'])
    expect(videoKeyProviders(runninghub, 'runninghub')).toEqual(['runninghub'])
  })

  it('resolves key provider display names from the registry', () => {
    expect(keyProviderLabel('agnes')).toBe(findImageProvider('agnes').label)
    expect(keyProviderLabel('runninghub')).toBe(findVideoProvider('runninghub').label)
  })

  it('creates the image adapter declared by protocol and keeps the registry id', async () => {
    const entry = findImageProvider('openai-images')
    let url = ''
    const adapter = createImageProvider(entry, {
      baseUrl: 'https://mock.local/v1',
      model: 'm',
      apiKey: 'k',
      headers: { 'x-extra': 'yes' },
      fetchImpl: (async (u: string, init?: RequestInit) => {
        url = String(u)
        const headers = new Headers(init?.headers)
        expect(headers.get('x-extra')).toBe('yes')
        return json({ data: [{ b64_json: Buffer.from('img').toString('base64') }] })
      }) as unknown as typeof fetch
    })
    expect(adapter.id).toBe(entry.id)
    const r = await adapter.generate({ prompt: 'p' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.bytes.toString()).toBe('img')
    expect(url).toBe('https://mock.local/v1/images/generations')
  })

  it('creates the video adapter declared by protocol and uses the configured baseUrl', async () => {
    const entry = findVideoProvider('runninghub')
    const urls: string[] = []
    const adapter = createVideoProvider(entry, {
      baseUrl: 'https://video.mock.local',
      apiKey: 'k',
      headers: { 'x-extra': 'yes' },
      fetchImpl: (async (u: string) => {
        urls.push(String(u))
        return json({ taskId: 't', status: 'SUCCESS', results: [{ fileUrl: 'v.mp4', fileType: 'mp4' }] })
      }) as unknown as typeof fetch
    })
    const r = await adapter.queryTask('t')
    expect(r.ok).toBe(true)
    expect(urls[0]).toBe('https://video.mock.local/openapi/v2/query')
  })

  it('ships a catalog the settings page can render', () => {
    const catalog = providerCatalog()
    expect(catalog.image.length).toBe(IMAGE_PROVIDERS.length)
    expect(catalog.video.length).toBe(VIDEO_PROVIDERS.length)
    expect(catalog.keyProviders.some((entry) => entry.id === 'agnes')).toBe(true)
    expect(catalog.keyProviders.some((entry) => entry.id === 'openai')).toBe(true)
  })
})
