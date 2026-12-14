import { describe, expect, it } from 'vitest'
import { createOpenAiLlm, extractJsonText } from './openai'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })
}

const base = { baseUrl: 'https://mock.local/v1', model: 'm', apiKey: 'k', retries: 0, retryDelayMs: 0 }

describe('openai llm', () => {
  it('returns content', async () => {
    const calls: unknown[] = []
    const llm = createOpenAiLlm({
      ...base,
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        calls.push(JSON.parse(String(init?.body)))
        return jsonResponse({ choices: [{ message: { content: 'hi' } }] })
      }) as unknown as typeof fetch
    })
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data).toBe('hi')
    expect(calls).toHaveLength(1)
  })

  it('sends extra headers', async () => {
    let headers: Record<string, string> = {}
    const llm = createOpenAiLlm({
      ...base,
      headers: { 'x-opencode-go': 'v1', 'http-referer': 'director-console' },
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        headers = (init?.headers ?? {}) as Record<string, string>
        return jsonResponse({ choices: [{ message: { content: 'ok' } }] })
      }) as unknown as typeof fetch
    })
    const r = await llm.complete({ messages: [] })
    expect(r.ok).toBe(true)
    expect(headers['x-opencode-go']).toBe('v1')
    expect(headers['http-referer']).toBe('director-console')
  })

  it('sends opencode session header for opencode base urls', async () => {
    let headers: Record<string, string> = {}
    const llm = createOpenAiLlm({
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
      model: 'm',
      apiKey: 'k',
      sessionId: 'sess-1',
      retries: 0,
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        headers = (init?.headers ?? {}) as Record<string, string>
        return jsonResponse({ choices: [{ message: { content: 'ok' } }] })
      }) as unknown as typeof fetch
    })
    const r = await llm.complete({ messages: [] })
    expect(r.ok).toBe(true)
    expect(headers['x-opencode-session']).toBe('sess-1')
    expect(headers['user-agent']).toBe('director-console/1.0')
  })

  it('reports token usage', async () => {
    const seen: { promptTokens: number; completionTokens: number }[] = []
    const llm = createOpenAiLlm({
      ...base,
      onUsage: (u) => seen.push(u),
      fetchImpl: (async () =>
        jsonResponse({
          choices: [{ message: { content: 'ok' } }],
          usage: { prompt_tokens: 120, completion_tokens: 30 }
        })) as unknown as typeof fetch
    })
    await llm.complete({ messages: [] })
    expect(seen[0]).toEqual({ promptTokens: 120, completionTokens: 30 })
  })

  it('maps 401 to AUTH', async () => {
    const llm = createOpenAiLlm({ ...base, fetchImpl: (async () => jsonResponse({}, 401)) as unknown as typeof fetch })
    const r = await llm.complete({ messages: [] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('AUTH')
  })

  it('marks 429 retryable', async () => {
    const llm = createOpenAiLlm({ ...base, fetchImpl: (async () => jsonResponse({}, 429)) as unknown as typeof fetch })
    const r = await llm.complete({ messages: [] })
    if (!r.ok) {
      expect(r.error.code).toBe('RATE_LIMIT')
      expect(r.error.retryable).toBe(true)
    }
  })

  it('parses json from fences', async () => {
    const llm = createOpenAiLlm({
      ...base,
      fetchImpl: (async () =>
        jsonResponse({ choices: [{ message: { content: '```json\n{"a":1}\n```' } }] })) as unknown as typeof fetch
    })
    const r = await llm.completeJson({ messages: [] }, (v) => v as { a: number })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.a).toBe(1)
  })

  it('falls back to plain text when json mode is rejected', async () => {
    let calls = 0
    const llm = createOpenAiLlm({
      ...base,
      retries: 0,
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        calls++
        const body = JSON.parse(String(init?.body)) as { response_format?: unknown }
        if (body.response_format) {
          return new Response(JSON.stringify({ error: { message: 'response_format is not supported' } }), { status: 400 })
        }
        return jsonResponse({ choices: [{ message: { content: '{"a":2}' } }] })
      }) as unknown as typeof fetch
    })
    const r = await llm.completeJson({ messages: [] }, (v) => v as { a: number })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.a).toBe(2)
    expect(calls).toBe(2)
  })

  it('rejects invalid json', async () => {
    const llm = createOpenAiLlm({
      ...base,
      fetchImpl: (async () => jsonResponse({ choices: [{ message: { content: 'not json' } }] })) as unknown as typeof fetch
    })
    const r = await llm.completeJson({ messages: [] }, (v) => v)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.code).toBe('PROVIDER_ERROR')
  })

  it('extracts json substring', () => {
    expect(extractJsonText('前言 {"a":1} 后记')).toBe('{"a":1}')
    expect(extractJsonText('```json\n[1,2]\n```')).toBe('[1,2]')
  })

  it('streams SSE chunks, ignores reasoning_content, and reports usage', async () => {
    const seen: { promptTokens: number; completionTokens: number }[] = []
    let sentBody: Record<string, unknown> = {}
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"delta":{"reasoning_content":"先思考一下"}}]}\n\n' +
              'data: {"choices":[{"delta":{"content":"{\\"ok\\":"}}]}\n\n'
          )
        )
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"delta":{"content":"true}"}}]}\n\n' +
              'data: {"choices":[],"usage":{"prompt_tokens":4100,"completion_tokens":1300}}\n\n' +
              'data: [DONE]\n\n'
          )
        )
        controller.close()
      }
    })
    const llm = createOpenAiLlm({
      ...base,
      onUsage: (u) => seen.push(u),
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream; charset=utf-8' }
        })
      }) as unknown as typeof fetch
    })
    const r = await llm.completeJson({ messages: [{ role: 'user', content: 'hi' }] }, (v) => v as { ok: boolean })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data).toEqual({ ok: true })
    expect(sentBody['stream']).toBe(true)
    expect(sentBody['stream_options']).toEqual({ include_usage: true })
    expect(seen[0]).toEqual({ promptTokens: 4100, completionTokens: 1300 })
  })

  it('falls back when stream_options is rejected', async () => {
    const bodies: Record<string, unknown>[] = []
    const llm = createOpenAiLlm({
      ...base,
      fetchImpl: (async (_u: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        bodies.push(body)
        if (body['stream_options']) {
          return new Response(JSON.stringify({ error: { message: 'Unknown parameter: stream_options' } }), { status: 400 })
        }
        return jsonResponse({ choices: [{ message: { content: 'ok' } }] })
      }) as unknown as typeof fetch
    })
    const r = await llm.complete({ messages: [{ role: 'user', content: 'x' }] })
    expect(r.ok).toBe(true)
    expect(bodies).toHaveLength(2)
    expect(bodies[1]?.['stream']).toBe(true)
    expect(bodies[1]?.['stream_options']).toBeUndefined()
  })

  it('keeps stream alive past idleTimeout when chunks arrive continuously', async () => {
    const encoder = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const piece of ['{"v":', '1', '}']) {
          await new Promise((r) => setTimeout(r, 35))
          controller.enqueue(encoder.encode(`data: {"choices":[{"delta":{"content":${JSON.stringify(piece)}}}]}\n\n`))
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'))
        controller.close()
      }
    })
    const llm = createOpenAiLlm({
      ...base,
      idleTimeoutMs: 70,
      timeoutMs: 500,
      fetchImpl: (async () =>
        new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        })) as unknown as typeof fetch
    })
    const r = await llm.completeJson({ messages: [] }, (v) => v as { v: number })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.data.v).toBe(1)
  })
})
