import { readFileSync } from 'node:fs'
import { extname } from 'node:path'
import { appError, err, ok } from '@dc/contracts'
import type { Result } from '@dc/contracts'
import type { ImageProvider, ImageRequest } from './openai'

export interface AgnesImageOptions {
  id?: string
  baseUrl: string
  apiKey: string
  model: string
  headers?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

interface AgnesResponse {
  data?: { b64_json?: string; url?: string }[]
}

function dataUri(path: string): string {
  const ext = extname(path).toLowerCase()
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'
  return `data:${mime};base64,${readFileSync(path).toString('base64')}`
}

function tierOf(size: string | undefined): string {
  if (size && /^(0\.5K|1K|2K|3K|4K)$/i.test(size.trim())) return size.trim().toUpperCase()
  // 本地传的是像素尺寸时，按 2K 档位出图，画幅交给 ratio
  return '2K'
}

/**
 * Agnes 原生协议（非 OpenAI 兼容）：
 * - 统一 POST /images/generations
 * - 图生图参考图放 extra_body.image（data URI 数组）
 * - response_format 必须放 extra_body 内
 * - 尺寸用档位 1K/2K/3K/4K + ratio，不接受任意像素尺寸
 */
export function createAgnesImage(opts: AgnesImageOptions): ImageProvider {
  const fetchImpl = opts.fetchImpl ?? fetch

  return {
    id: opts.id ?? 'agnes',
    async generate(req: ImageRequest): Promise<Result<{ bytes: Buffer; mime: string }>> {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 300_000)
      try {
        const refs = (req.references ?? []).slice(0, 9)
        const base = opts.baseUrl.replace(/\/$/, '')
        const body: Record<string, unknown> = {
          model: opts.model,
          prompt: req.prompt,
          size: tierOf(req.size),
          ...(req.ratio ? { ratio: req.ratio } : {}),
          extra_body: {
            response_format: 'b64_json',
            ...(refs.length ? { image: refs.map(dataUri) } : {})
          }
        }
        const call = async (): Promise<Response> =>
          fetchImpl(`${base}/images/generations`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${opts.apiKey}`,
              ...(opts.headers ?? {})
            },
            body: JSON.stringify(body),
            signal: controller.signal
          })
        let res = await call()
        // 该平台的内容审核偶发误判（同一提示词重试可过），只在 policy 400 时重试
        for (let attempt = 0; !res.ok && res.status === 400 && attempt < 4; attempt++) {
          const text = await res.text().catch(() => '')
          if (!/content_policy_violation|无法生成该内容/.test(text)) break
          await new Promise((r) => setTimeout(r, 1000))
          res = await call()
        }
        if (!res.ok) {
          const text = await res.text().catch(() => '')
          if (res.status === 401 || res.status === 403) return err(appError('auth', 'AUTH', `生图鉴权失败（${res.status}）`, { cause: text.slice(0, 300) }))
          if (res.status === 429) return err(appError('queue', 'RATE_LIMIT', '生图限流', { cause: text.slice(0, 300) }))
          return err(appError('run', 'PROVIDER_ERROR', `生图失败（${res.status}）`, { cause: text.slice(0, 300) }))
        }
        const data = (await res.json()) as AgnesResponse
        const b64 = data.data?.[0]?.b64_json
        if (b64) return ok({ bytes: Buffer.from(b64, 'base64'), mime: 'image/png' })
        const url = data.data?.[0]?.url
        if (!url) return err(appError('run', 'PROVIDER_ERROR', '生图返回缺少 b64_json/url'))
        const img = await fetchImpl(url)
        if (!img.ok) return err(appError('run', 'PROVIDER_ERROR', `下载生成图失败（${img.status}）`))
        return ok({ bytes: Buffer.from(await img.arrayBuffer()), mime: img.headers.get('content-type') ?? 'image/png' })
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
