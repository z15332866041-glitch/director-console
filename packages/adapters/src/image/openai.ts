import { appError, err, ok } from '@dc/contracts'
import type { Result } from '@dc/contracts'

export interface ImageRequest {
  prompt: string
  references?: string[]
  size?: string
}

export interface ImageProvider {
  id: string
  generate(req: ImageRequest): Promise<Result<{ bytes: Buffer; mime: string }>>
}

export interface OpenAiImageOptions {
  baseUrl: string
  apiKey: string
  model?: string
  size?: string
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export function createOpenAiImage(opts: OpenAiImageOptions): ImageProvider {
  const fetchImpl = opts.fetchImpl ?? fetch
  return {
    id: 'openai-images',
    async generate(req) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000)
      try {
        const res = await fetchImpl(`${opts.baseUrl.replace(/\/$/, '')}/images/generations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify({
            model: opts.model ?? 'gpt-image-1',
            prompt: req.prompt,
            n: 1,
            size: req.size ?? opts.size ?? '1024x1024',
            response_format: 'b64_json'
          }),
          signal: controller.signal
        })
        if (!res.ok) {
          const body = await res.text().catch(() => '')
          if (res.status === 401 || res.status === 403) {
            return err(appError('auth', 'AUTH', `生图鉴权失败（${res.status}）`, { cause: body.slice(0, 300) }))
          }
          if (res.status === 429) return err(appError('queue', 'RATE_LIMIT', '生图限流', { cause: body.slice(0, 300) }))
          return err(appError('run', 'PROVIDER_ERROR', `生图失败（${res.status}）`, { cause: body.slice(0, 300) }))
        }
        const data = (await res.json()) as { data?: { b64_json?: string }[] }
        const b64 = data.data?.[0]?.b64_json
        if (!b64) return err(appError('run', 'PROVIDER_ERROR', '生图返回缺少 b64_json'))
        return ok({ bytes: Buffer.from(b64, 'base64'), mime: 'image/png' })
      } catch (e) {
        const aborted = e instanceof Error && (e.name === 'AbortError' || /abort/i.test(e.message))
        return err(
          appError('run', 'TIMEOUT', aborted ? '生图超时' : `生图网络错误：${e instanceof Error ? e.message : String(e)}`, {
            retryable: true
          })
        )
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
