import { describe, expect, it, vi } from 'vitest'
import { createMinimaxAudio, hexToBuffer } from './minimax'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const AUDIO_HEX = Buffer.from('fake-mp3-bytes').toString('hex')

function ok(voiceId = 'ttv-voice-1'): Response {
  return json({ voice_id: voiceId, trial_audio: AUDIO_HEX, base_resp: { status_code: 0 } })
}

describe('hexToBuffer', () => {
  it('decodes valid hex', () => {
    expect(hexToBuffer('68656c6c6f').toString()).toBe('hello')
  })

  it('rejects empty, odd-length and non-hex audio', () => {
    expect(() => hexToBuffer('')).toThrowError(/不是合法 hex/)
    expect(() => hexToBuffer('abc')).toThrowError(/不是合法 hex/)
    expect(() => hexToBuffer('zz11')).toThrowError(/不是合法 hex/)
    expect(() => hexToBuffer(undefined)).toThrowError(/不是合法 hex/)
    expect(() => hexToBuffer('abcd'.slice(0, 3))).toThrowError(/不是合法 hex/)
  })
})

describe('minimax audio adapter', () => {
  it('posts only prompt/preview_text to /voice_design and decodes trial_audio', async () => {
    const calls: { url: string; init?: RequestInit }[] = []
    const client = createMinimaxAudio({
      apiKey: 'k-123',
      baseUrl: 'https://api.minimax.io/v1',
      fetchImpl: (async (url: string, init?: RequestInit) => {
        calls.push({ url, init })
        return ok()
      }) as unknown as typeof fetch
    })
    const r = await client.designVoice({ prompt: '六维描述', previewText: '试听文本' })
    expect(r.voiceId).toBe('ttv-voice-1')
    expect(r.audio.toString()).toBe('fake-mp3-bytes')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://api.minimax.io/v1/voice_design')
    const body = JSON.parse(String(calls[0]!.init?.body)) as Record<string, unknown>
    expect(body).toEqual({ prompt: '六维描述', preview_text: '试听文本' })
    expect(body['model']).toBeUndefined()
    const headers = new Headers(calls[0]!.init?.headers)
    expect(headers.get('authorization')).toBe('Bearer k-123')
  })

  it('treats HTTP 200 with non-zero base_resp.status_code as failure', async () => {
    const client = createMinimaxAudio({
      apiKey: 'k',
      baseUrl: 'https://api.minimax.io/v1',
      fetchImpl: (async () =>
        json({ base_resp: { status_code: 2013, status_msg: 'bad params' } })) as unknown as typeof fetch
    })
    await expect(client.designVoice({ prompt: 'p', previewText: 't' })).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('参数不合法')
    })
  })

  it('rejects missing trial_audio and missing voice_id instead of crashing', async () => {
    const noAudio = createMinimaxAudio({
      apiKey: 'k',
      baseUrl: 'https://api.minimax.io/v1',
      fetchImpl: (async () => json({ voice_id: 'v', base_resp: { status_code: 0 } })) as unknown as typeof fetch
    })
    await expect(noAudio.designVoice({ prompt: 'p', previewText: 't' })).rejects.toThrowError(/不是合法 hex/)
    const noVoice = createMinimaxAudio({
      apiKey: 'k',
      baseUrl: 'https://api.minimax.io/v1',
      fetchImpl: (async () => json({ trial_audio: AUDIO_HEX, base_resp: { status_code: 0 } })) as unknown as typeof fetch
    })
    await expect(noVoice.designVoice({ prompt: 'p', previewText: 't' })).rejects.toThrowError(/缺少 voice_id/)
  })

  it('retries rate-limit codes at most twice, then returns the audio', async () => {
    let n = 0
    const sleeps: number[] = []
    const client = createMinimaxAudio({
      apiKey: 'k',
      baseUrl: 'https://api.minimax.io/v1',
      sleep: async (ms) => {
        sleeps.push(ms)
      },
      fetchImpl: (async () => {
        n++
        if (n === 1) return json({ base_resp: { status_code: 1002, status_msg: 'rate' } })
        if (n === 2) return json({ base_resp: { status_code: 1039, status_msg: 'rate' } })
        return ok()
      }) as unknown as typeof fetch
    })
    const r = await client.designVoice({ prompt: 'p', previewText: 't' })
    expect(r.voiceId).toBe('ttv-voice-1')
    expect(n).toBe(3)
    expect(sleeps).toEqual([1000, 3000])
  })

  it('gives up after two retries and surfaces the rate-limit error', async () => {
    let n = 0
    const client = createMinimaxAudio({
      apiKey: 'k',
      baseUrl: 'https://api.minimax.io/v1',
      sleep: async () => {},
      fetchImpl: (async () => {
        n++
        return json({ base_resp: { status_code: 1002, status_msg: 'rate' } })
      }) as unknown as typeof fetch
    })
    await expect(client.designVoice({ prompt: 'p', previewText: 't' })).rejects.toMatchObject({
      code: 'PROVIDER_ERROR',
      retryable: true
    })
    expect(n).toBe(3)
  })

  it('never retries auth / region / balance / permission errors', async () => {
    for (const code of [1004, 2049, 1008, 2038]) {
      const fetchMock = vi.fn(async () => json({ base_resp: { status_code: code, status_msg: 'no' } }))
      const client = createMinimaxAudio({
        apiKey: 'k',
        baseUrl: 'https://api.minimax.io/v1',
        sleep: async () => {},
        fetchImpl: fetchMock as unknown as typeof fetch
      })
      await expect(client.designVoice({ prompt: 'p', previewText: 't' })).rejects.toMatchObject({ retryable: false })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
  })

  it('maps 429 to a retryable rate-limit error', async () => {
    let n = 0
    const client = createMinimaxAudio({
      apiKey: 'k',
      baseUrl: 'https://api.minimax.io/v1',
      sleep: async () => {},
      fetchImpl: (async () => {
        n++
        return n === 1 ? json({}, 429) : ok()
      }) as unknown as typeof fetch
    })
    const r = await client.designVoice({ prompt: 'p', previewText: 't' })
    expect(r.voiceId).toBe('ttv-voice-1')
    expect(n).toBe(2)
  })
})
