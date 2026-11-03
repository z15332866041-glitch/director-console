import { describe, expect, it } from 'vitest'
import { createOpenAiImage } from './openai'

const base = { baseUrl: 'https://mock.local/v1', apiKey: 'k', model: 'm' }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('openai image adapter', () => {
  it('decodes b64 image', async () => {
    let body: Record<string, unknown> = {}
    const provider = createOpenAiImage({
      ...base,
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        body = JSON.parse(String(init?.body))
        return json({ data: [{ b64_json: Buffer.from('img').toString('base64') }] })
      }) as unknown as typeof fetch
    })
    const r = await provider.generate({ prompt: 'a cat' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.bytes.toString()).toBe('img')
    expect(body['prompt']).toBe('a cat')
  })

  it('maps 401 to AUTH', async () => {
    const provider = createOpenAiImage({ ...base, fetchImpl: (async () => json({}, 401)) as unknown as typeof fetch })
    const r = await provider.generate({ prompt: 'x' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('AUTH')
  })

  it('rejects missing b64', async () => {
    const provider = createOpenAiImage({ ...base, fetchImpl: (async () => json({ data: [{}] })) as unknown as typeof fetch })
    const r = await provider.generate({ prompt: 'x' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('PROVIDER_ERROR')
  })
})
