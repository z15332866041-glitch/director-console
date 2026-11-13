import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

  it('uses multipart edits when references exist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-img-adapter-'))
    const ref = join(dir, 'a.png')
    writeFileSync(ref, Buffer.from([1, 2]))
    let url = ''
    let images = 0
    const provider = createOpenAiImage({
      ...base,
      fetchImpl: (async (u: string, init?: RequestInit) => {
        url = u
        const body = init?.body
        if (body instanceof FormData) images = body.getAll('image[]').length
        return json({ data: [{ b64_json: Buffer.from('x').toString('base64') }] })
      }) as unknown as typeof fetch
    })
    const r = await provider.generate({ prompt: 'p', references: [ref] })
    expect(r.ok).toBe(true)
    expect(url).toContain('/images/edits')
    expect(images).toBe(1)
  })

  it('sends Agnes gateway refs to /images/generations with image data URIs (not /images/edits)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dc-img-agnes-'))
    const ref = join(dir, 'a.png')
    writeFileSync(ref, Buffer.from([1, 2, 3]))
    let url = ''
    let body: Record<string, unknown> = {}
    const provider = createOpenAiImage({
      baseUrl: 'https://apihub.agnes-ai.com/v1',
      apiKey: 'k',
      model: 'agnes-image-2.1-flash',
      fetchImpl: (async (u: string, init?: RequestInit) => {
        url = u
        body = JSON.parse(String(init?.body)) as Record<string, unknown>
        return json({ data: [{ b64_json: Buffer.from('img').toString('base64') }] })
      }) as unknown as typeof fetch
    })
    const r = await provider.generate({ prompt: '同一角色坐在门口', references: [ref], size: '2K', ratio: '16:9' })
    expect(r.ok).toBe(true)
    expect(url.endsWith('/images/generations')).toBe(true)
    expect(Array.isArray(body['image'])).toBe(true)
    expect(String((body['image'] as string[])[0])).toMatch(/^data:image\/png;base64,/)
    expect(body['ratio']).toBe('16:9')
    expect(body['extra_body']).toMatchObject({ response_format: 'b64_json' })
  })

  it('falls back to the ratio parameter when the exact size is rejected', async () => {
    let calls = 0
    const bodies: Record<string, unknown>[] = []
    const provider = createOpenAiImage({
      ...base,
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        calls++
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
        if (calls === 1) return json({ error: { message: 'invalid size' } }, 400)
        return json({ data: [{ b64_json: Buffer.from('ok').toString('base64') }] })
      }) as unknown as typeof fetch
    })
    const r = await provider.generate({ prompt: '角色设定图', size: '1024x1536', ratio: '2:3' })
    expect(r.ok).toBe(true)
    expect(calls).toBe(2)
    expect(bodies[0]).toMatchObject({ size: '1024x1536', ratio: '2:3' })
    expect(bodies[1]).toMatchObject({ ratio: '2:3' })
    expect(bodies[1]?.['size']).toBeUndefined()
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
