import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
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
  /** 供应商 id（注册表口径），用于用量记账 */
  id?: string
  baseUrl: string
  apiKey: string
  model: string
  size?: string
  headers?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export function createOpenAiImage(opts: OpenAiImageOptions): ImageProvider {
  const fetchImpl = opts.fetchImpl ?? fetch
  const extraHeaders = opts.headers ?? {}
  return {
    id: opts.id ?? 'openai-images',
    async generate(req) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000)
      try {
        const base = opts.baseUrl.replace(/\/$/, '')
        const refs = req.references ?? []
        let url = `${base}/images/generations`
        let body: BodyInit
        const headers: Record<string, string> = { authorization: `Bearer ${opts.apiKey}`, ...extraHeaders }
        if (refs.length > 0) {
          url = `${base}/images/edits`
          const form = new FormData()
          form.append('model', opts.model)
          form.append('prompt', req.prompt)
          form.append('n', '1')
          form.append('size', req.size ?? opts.size ?? '1024x1024')
          form.append('response_format', 'b64_json')
          for (const ref of refs.slice(0, 9)) {
            form.append('image[]', new Blob([readFileSync(ref)], { type: 'image/png' }), basename(ref))
          }
          body = form
        } else {
          headers['content-type'] = 'application/json'
          body = JSON.stringify({
            model: opts.model,
            prompt: req.prompt,
            n: 1,
            size: req.size ?? opts.size ?? '1024x1024',
            response_format: 'b64_json'
          })
        }
        const res = await fetchImpl(url, { method: 'POST', headers, body, signal: controller.signal })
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
