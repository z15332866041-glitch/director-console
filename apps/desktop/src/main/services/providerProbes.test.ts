import { describe, expect, it } from 'vitest'
import { createProviderProbes } from './providerProbes'
import type { LlmConfig } from './llmConfigService'

function config(overrides: Partial<LlmConfig> = {}): LlmConfig {
  return {
    provider: 'openai',
    baseUrl: 'https://llm.mock.local/v1',
    model: 'mock-model',
    headers: {},
    imageProvider: 'agnes',
    imageBaseUrl: 'https://image.mock.local/v1',
    imageModel: 'mock-image',
    imageHeaders: {},
    videoProvider: 'runninghub',
    videoBaseUrl: 'https://video.mock.local',
    videoHeaders: {},
    videoInstanceType: 'plus',
    videoDynamicPruneSlots: true,
    audioProvider: 'minimax-intl',
    audioBaseUrl: 'https://audio.mock.local/v1',
    ...overrides
  }
}

function recorder(status = 200) {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init })
    return new Response('{}', { status })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}

describe('provider probes', () => {
  it('Agnes probe hits the configured image baseUrl /models', async () => {
    const { calls, fetchImpl } = recorder()
    const probes = createProviderProbes({
      getConfig: () => config({ imageBaseUrl: 'https://image-a.mock.local/v1' }),
      fetchImpl
    })
    const result = await probes.agnes!('key')
    expect(result.ok).toBe(true)
    expect(calls[0]!.url).toBe('https://image-a.mock.local/v1/models')
  })

  it('follows config changes instead of a hardcoded domain', async () => {
    let cfg = config({ imageBaseUrl: 'https://image-a.mock.local/v1' })
    const first = recorder()
    const probes = createProviderProbes({ getConfig: () => cfg, fetchImpl: first.fetchImpl })
    await probes.agnes!('key')
    expect(first.calls[0]!.url).toBe('https://image-a.mock.local/v1/models')

    cfg = config({ imageProvider: 'openai-images', imageBaseUrl: 'https://image-b.mock.local/v2' })
    const second = recorder()
    const probes2 = createProviderProbes({ getConfig: () => cfg, fetchImpl: second.fetchImpl })
    await probes2.agnes!('key')
    expect(second.calls[0]!.url).toBe('https://image-b.mock.local/v2/models')
    expect(second.calls[0]!.url).not.toContain('agnes-ai.com')
  })

  it('RunningHub probe posts to the configured video baseUrl', async () => {
    const { calls, fetchImpl } = recorder()
    const probes = createProviderProbes({
      getConfig: () => config({ videoBaseUrl: 'https://video.mock.local' }),
      fetchImpl
    })
    const result = await probes.runninghub!('key')
    expect(result.ok).toBe(true)
    expect(calls[0]!.url).toBe('https://video.mock.local/task/openapi/status')
    expect(calls[0]!.init?.method).toBe('POST')
  })

  it('forwards configured headers for image and video probes', async () => {
    const { calls, fetchImpl } = recorder()
    const probes = createProviderProbes({
      getConfig: () =>
        config({
          imageBaseUrl: 'https://img.example.com/v1',
          imageHeaders: { 'x-image-token': 'a' },
          videoBaseUrl: 'https://video.example.com',
          videoHeaders: { 'x-video-token': 'b' }
        }),
      fetchImpl
    })
    await probes.agnes!('key')
    await probes.runninghub!('key')

    const imageHeaders = new Headers(calls[0]!.init?.headers)
    expect(imageHeaders.get('authorization')).toBe('Bearer key')
    expect(imageHeaders.get('x-image-token')).toBe('a')

    const videoHeaders = new Headers(calls[1]!.init?.headers)
    expect(videoHeaders.get('x-video-token')).toBe('b')
  })

  it('maps non-200 responses to failure messages', async () => {
    const { fetchImpl } = recorder(401)
    const probes = createProviderProbes({ getConfig: () => config(), fetchImpl })
    const agnes = await probes.agnes!('key')
    expect(agnes.ok).toBe(false)
    expect(agnes.message).toContain('401')
    const runninghub = await probes.runninghub!('key')
    expect(runninghub.ok).toBe(false)
  })

  it('reports network errors without throwing', async () => {
    const probes = createProviderProbes({
      getConfig: () => config(),
      fetchImpl: (async () => {
        throw new Error('boom')
      }) as unknown as typeof fetch
    })
    const result = await probes.agnes!('key')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('boom')
  })
})
