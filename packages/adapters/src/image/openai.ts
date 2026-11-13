import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { appError, err, ok } from '@dc/contracts'
import type { Result } from '@dc/contracts'

export interface ImageRequest {
  prompt: string
  references?: string[]
  size?: string
  /** 宽高比回退参数（如 2:3）：显式 size 被供应商拒绝时改用 */
  ratio?: string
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

interface BuiltRequest {
  url: string
  body: BodyInit
  headers: Record<string, string>
}

export function createOpenAiImage(opts: OpenAiImageOptions): ImageProvider {
  const fetchImpl = opts.fetchImpl ?? fetch

  /** 参考图转 Data URI：Agnes 图生图只认 URL 或 Data URI Base64 */
  function dataUri(filePath: string): string {
    const ext = extname(filePath).toLowerCase()
    const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'
    return `data:${mime};base64,${readFileSync(filePath).toString('base64')}`
  }

  /**
   * 拼请求体。size 与 ratio 至少给一个：
   * - 默认按精确尺寸发（size）；
   * - 供应商不认这个尺寸时，回退成「档位/默认尺寸 + 宽高比」再发一次。
   */
  function buildRequest(refs: string[], prompt: string, size: string | undefined, ratio: string | undefined): BuiltRequest {
    const base = opts.baseUrl.replace(/\/$/, '')
    const headers: Record<string, string> = { authorization: `Bearer ${opts.apiKey}`, ...(opts.headers ?? {}) }
    // Agnes（含 apihub 网关）的图生图不是 /images/edits，而是 /images/generations + image 数组：
    // https://www.agnes-ai.cn/zh-Hans/docs/agnes-image-25-flash （image 为图生图/多图合成必填，支持 Data URI）
    if (refs.length > 0 && /agnes-ai\.(com|cn)/.test(base)) {
      headers['content-type'] = 'application/json'
      return {
        url: `${base}/images/generations`,
        body: JSON.stringify({
          model: opts.model,
          prompt,
          ...(size ? { size } : {}),
          ...(ratio ? { ratio } : {}),
          image: refs.slice(0, 9).map((ref) => dataUri(ref)),
          extra_body: { response_format: 'b64_json' }
        }),
        headers
      }
    }
    if (refs.length > 0) {
      const form = new FormData()
      form.append('model', opts.model)
      form.append('prompt', prompt)
      form.append('n', '1')
      if (size) form.append('size', size)
      if (ratio) form.append('ratio', ratio)
      form.append('response_format', 'b64_json')
      for (const ref of refs.slice(0, 9)) {
        form.append('image[]', new Blob([readFileSync(ref)], { type: 'image/png' }), basename(ref))
      }
      return { url: `${base}/images/edits`, body: form, headers }
    }
    headers['content-type'] = 'application/json'
    return {
      url: `${base}/images/generations`,
      body: JSON.stringify({
        model: opts.model,
        prompt,
        n: 1,
        ...(size ? { size } : {}),
        ...(ratio ? { ratio } : {}),
        response_format: 'b64_json'
      }),
      headers
    }
  }

  return {
    id: opts.id ?? 'openai-images',
    async generate(req) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 120_000)
      try {
        const refs = req.references ?? []
        const explicitSize = Boolean(req.size)
        let request = buildRequest(refs, req.prompt, req.size ?? opts.size ?? '1024x1024', req.ratio)
        let res = await fetchImpl(request.url, {
          method: 'POST',
          headers: request.headers,
          body: request.body,
          signal: controller.signal
        })
        // 供应商不支持这个精确尺寸（400）时回退到 2:3 比例参数，只重试一次
        if (!res.ok && res.status === 400 && explicitSize && req.ratio) {
          await res.text().catch(() => '')
          request = buildRequest(refs, req.prompt, opts.size, req.ratio)
          res = await fetchImpl(request.url, {
            method: 'POST',
            headers: request.headers,
            body: request.body,
            signal: controller.signal
          })
        }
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
