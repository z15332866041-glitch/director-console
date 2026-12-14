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
  /** 是否默认走 SSE 流式传输（默认 true，规避长思考/长输出撞网关 60–100s 首字节超时） */
  stream?: boolean
  /** 单次请求总超时（毫秒，默认 600_000 = 10 分钟） */
  timeoutMs?: number
  /** 流式/等待首字节空闲超时（毫秒，默认 120_000 = 2 分钟；每次收到数据块自动重置） */
  idleTimeoutMs?: number
  retries?: number
  retryDelayMs?: number
  fetchImpl?: typeof fetch
}

interface ChatChoice {
  message?: { content?: string }
  delta?: { content?: string; reasoning_content?: string }
}

interface ChatUsage {
  prompt_tokens?: number
  completion_tokens?: number
}

interface ChatChunk {
  choices?: ChatChoice[]
  usage?: ChatUsage | null
  error?: { message?: string; code?: string | number; type?: string }
}

const DEFAULT_TIMEOUT_MS = 600_000
const DEFAULT_IDLE_TIMEOUT_MS = 120_000

function envPositiveInt(name: string): number | undefined {
  const raw = typeof process !== 'undefined' ? process.env[name] : undefined
  if (!raw) return undefined
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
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

async function readSseContent(
  res: Response,
  onActivity: () => void,
  onUsage?: (usage: { promptTokens: number; completionTokens: number }) => void
): Promise<Result<string>> {
  const reader = res.body?.getReader()
  if (!reader) {
    return err(appError('run', 'PROVIDER_ERROR', 'LLM 流式响应体为空', { retryable: true }))
  }
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  const state: { lastUsage: ChatUsage | null; streamError: string | null } = {
    lastUsage: null,
    streamError: null
  }

  const consumeLine = (rawLine: string): void => {
    const line = rawLine.trim()
    if (!line || line.startsWith(':') || !line.startsWith('data:')) return
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') return
    try {
      const parsed = JSON.parse(payload) as ChatChunk
      if (parsed.error?.message) {
        state.streamError = parsed.error.message
        return
      }
      if (parsed.usage) state.lastUsage = parsed.usage
      const piece = parsed.choices?.[0]?.delta?.content ?? parsed.choices?.[0]?.message?.content
      if (typeof piece === 'string' && piece.length > 0) content += piece
    } catch {
      // 忽略非 JSON 心跳或截断注释帧
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      onActivity()
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) consumeLine(line)
    }
    buffer += decoder.decode()
    if (buffer.trim()) {
      for (const line of buffer.split(/\r?\n/)) consumeLine(line)
    }
  } finally {
    reader.releaseLock()
  }

  if (state.lastUsage) {
    onUsage?.({
      promptTokens: Number(state.lastUsage.prompt_tokens ?? 0),
      completionTokens: Number(state.lastUsage.completion_tokens ?? 0)
    })
  }
  if (state.streamError && !content.trim()) {
    return err(
      appError('run', 'PROVIDER_ERROR', `LLM 流式响应错误：${state.streamError.slice(0, 200)}`, { retryable: true })
    )
  }
  if (!content.trim()) {
    return err(appError('run', 'PROVIDER_ERROR', 'LLM 返回空内容', { retryable: true }))
  }
  return ok(content)
}

export function createOpenAiLlm(
  opts: OpenAiLlmOptions
): LlmProvider & { completeJson<T>(req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>> } {
  const fetchImpl = opts.fetchImpl ?? fetch
  const retries = opts.retries ?? 2
  const delay = opts.retryDelayMs ?? 500
  const timeoutMs = opts.timeoutMs ?? envPositiveInt('DC_LLM_TIMEOUT_MS') ?? DEFAULT_TIMEOUT_MS
  const idleTimeoutMs = Math.min(
    opts.idleTimeoutMs ?? envPositiveInt('DC_LLM_IDLE_TIMEOUT_MS') ?? DEFAULT_IDLE_TIMEOUT_MS,
    timeoutMs
  )
  let supportsStream = opts.stream ?? true
  let supportsStreamOptions = true

  async function onceRaw(
    req: LlmRequest,
    jsonMode: boolean,
    useStream: boolean,
    useStreamOptions: boolean
  ): Promise<Result<string>> {
    const controller = new AbortController()
    let abortReason: 'idle' | 'total' | null = null
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const resetIdle = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        abortReason = 'idle'
        controller.abort()
      }, idleTimeoutMs)
    }
    const totalTimer = setTimeout(() => {
      abortReason = 'total'
      controller.abort()
    }, timeoutMs)
    resetIdle()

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
          ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
          ...(useStream ? { stream: true } : {}),
          ...(useStream && useStreamOptions ? { stream_options: { include_usage: true } } : {})
        }),
        signal: controller.signal
      })
      resetIdle()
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
      const contentType = res.headers.get('content-type') ?? ''
      if (useStream && /text\/event-stream/i.test(contentType)) {
        return await readSseContent(res, resetIdle, opts.onUsage)
      }
      const data = (await res.json()) as {
        choices?: ChatChoice[]
        usage?: ChatUsage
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
      const aborted =
        abortReason !== null || (e instanceof Error && (e.name === 'AbortError' || /abort/i.test(e.message)))
      const timeoutMsg =
        abortReason === 'idle'
          ? `LLM 请求超时（超过 ${Math.round(idleTimeoutMs / 1000)} 秒未收到模型响应）`
          : `LLM 请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒未完成）`
      return err(
        appError('run', 'TIMEOUT', aborted ? timeoutMsg : `LLM 网络错误：${e instanceof Error ? e.message : String(e)}`, {
          retryable: true
        })
      )
    } finally {
      clearTimeout(totalTimer)
      if (idleTimer) clearTimeout(idleTimer)
    }
  }

  async function once(req: LlmRequest, jsonMode: boolean): Promise<Result<string>> {
    let last = await onceRaw(req, jsonMode, supportsStream, supportsStreamOptions)
    // 部分 OpenAI 兼容网关不支持 stream_options，400 时自动去掉并记住
    if (
      !last.ok &&
      supportsStream &&
      supportsStreamOptions &&
      last.error.code === 'PROVIDER_ERROR' &&
      /stream_options|include_usage/i.test(last.error.message)
    ) {
      supportsStreamOptions = false
      last = await onceRaw(req, jsonMode, supportsStream, false)
    }
    // 极少数网关不支持 SSE 流式，400 时自动降级为非流式并记住
    if (
      !last.ok &&
      supportsStream &&
      last.error.code === 'PROVIDER_ERROR' &&
      /\bstream\b|streaming|event-stream/i.test(last.error.message)
    ) {
      supportsStream = false
      last = await onceRaw(req, jsonMode, false, false)
    }
    return last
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
      let useJsonMode = true
      let last = await once(req, useJsonMode)
      // 部分 OpenAI 兼容网关不支持 response_format，400 时退回纯文本再提取 JSON
      if (!last.ok && /response_format|json_object|json mode/i.test(last.error.message)) {
        useJsonMode = false
        last = await once(req, useJsonMode)
      }
      for (let i = 0; i < retries && !last.ok && isRetryable(last.error.code); i++) {
        if (delay > 0) await new Promise((r) => setTimeout(r, delay * 2 ** i))
        last = await once(req, useJsonMode)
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
