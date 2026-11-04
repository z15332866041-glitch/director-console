import { appError, err, ok } from '@dc/contracts'
import type { LlmProvider, LlmRequest, Result } from '@dc/contracts'

export interface OpenAiLlmOptions {
  id?: string
  baseUrl: string
  model: string
  apiKey: string
  headers?: Record<string, string>
  /** 稳定会话 ID（opencode go 需要 x-opencode-session） */
  sessionId?: string
  /** 每次请求成功后回报 token 用量 */
  onUsage?: (usage: { promptTokens: number; completionTokens: number }) => void
  timeoutMs?: number
  retries?: number
  retryDelayMs?: number
  fetchImpl?: typeof fetch
}

interface ChatChoice {
  message?: { content?: string }
}

function isRetryable(code: string): boolean {
  return code === 'RATE_LIMIT' || code === 'TIMEOUT'
}

function stripFence(text: string): string {
  const t = text.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t)
  if (fence?.[1]) return fence[1].trim()
  return t
}

export function extractJsonText(text: string): string {
  const t = stripFence(text)
  const start = t.search(/[[{]/)
  if (start < 0) return t
  const open = t[start]
  const close = open === '{' ? '}' : ']'
  const end = t.lastIndexOf(close)
  return end > start ? t.slice(start, end + 1) : t
}

export function createOpenAiLlm(
  opts: OpenAiLlmOptions
): LlmProvider & { completeJson<T>(req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>> } {
  const fetchImpl = opts.fetchImpl ?? fetch
  const retries = opts.retries ?? 2
  const delay = opts.retryDelayMs ?? 500
  const timeoutMs = opts.timeoutMs ?? 60_000

  async function once(req: LlmRequest, jsonMode: boolean): Promise<Result<string>> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(`${opts.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${opts.apiKey}`,
          'user-agent': 'director-console/1.0',
          ...(opts.sessionId && /opencode\.ai/i.test(opts.baseUrl) ? { 'x-opencode-session': opts.sessionId } : {}),
          ...(opts.headers ?? {})
        },
        body: JSON.stringify({
          model: opts.model,
          messages: [
            ...(req.system ? [{ role: 'system', content: req.system }] : []),
            ...req.messages
          ],
          ...(req.temperature === undefined ? {} : { temperature: req.temperature }),
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {})
        }),
        signal: controller.signal
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        if (res.status === 401 || res.status === 403) {
          return err(appError('auth', 'AUTH', `LLM 鉴权失败（${res.status}）`, { cause: body.slice(0, 300) }))
        }
        if (res.status === 429) {
          return err(appError('queue', 'RATE_LIMIT', 'LLM 限流', { cause: body.slice(0, 300) }))
        }
        return err(
          appError('run', 'PROVIDER_ERROR', `LLM 请求失败（${res.status}）：${body.slice(0, 200)}`, {
            cause: body.slice(0, 300),
            retryable: res.status >= 500
          })
        )
      }
      const data = (await res.json()) as {
        choices?: ChatChoice[]
        usage?: { prompt_tokens?: number; completion_tokens?: number }
      }
      if (data.usage) {
        opts.onUsage?.({
          promptTokens: Number(data.usage.prompt_tokens ?? 0),
          completionTokens: Number(data.usage.completion_tokens ?? 0)
        })
      }
      const content = data.choices?.[0]?.message?.content
      if (typeof content !== 'string' || !content.trim()) {
        return err(appError('run', 'PROVIDER_ERROR', 'LLM 返回空内容', { retryable: true }))
      }
      return ok(content)
    } catch (e) {
      const aborted = e instanceof Error && (e.name === 'AbortError' || /abort/i.test(e.message))
      return err(
        appError('run', 'TIMEOUT', aborted ? 'LLM 请求超时' : `LLM 网络错误：${e instanceof Error ? e.message : String(e)}`, {
          retryable: true
        })
      )
    } finally {
      clearTimeout(timer)
    }
  }

  async function complete(req: LlmRequest): Promise<Result<string>> {
    let last = await once(req, false)
    for (let i = 0; i < retries && !last.ok && isRetryable(last.error.code); i++) {
      if (delay > 0) await new Promise((r) => setTimeout(r, delay * 2 ** i))
      last = await once(req, false)
    }
    return last
  }

  return {
    id: opts.id ?? 'openai-compatible',
    complete,
    async completeJson<T>(req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>> {
      let last = await once(req, true)
      // 部分 OpenAI 兼容网关不支持 response_format，400 时退回纯文本再提取 JSON
      if (!last.ok && /response_format|json_object|json mode/i.test(last.error.message)) {
        last = await once(req, false)
      }
      for (let i = 0; i < retries && !last.ok && isRetryable(last.error.code); i++) {
        if (delay > 0) await new Promise((r) => setTimeout(r, delay * 2 ** i))
        last = await once(req, true)
      }
      if (!last.ok) return last
      try {
        const value: unknown = JSON.parse(extractJsonText(last.data))
        return ok(parse(value))
      } catch (e) {
        return err(
          appError('validate', 'PROVIDER_ERROR', `LLM 返回的 JSON 不合法：${e instanceof Error ? e.message : String(e)}`, {
            hints: ['重试一次', '换用 JSON 能力更强的模型', '缩小输出字段']
          })
        )
      }
    }
  }
}
