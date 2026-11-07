import { appError } from '@dc/contracts'
import type { AppError } from '@dc/contracts'

/**
 * MiniMax 音色设计适配器（POST {base}/voice_design）。
 *
 * 只做「参考音生成」：返回的 voice_id 只登记、不做合成，trial_audio（hex）解码后落盘就是参考音。
 * 绝不调用 t2a_v2 —— 一旦调合成就是每个音色 ¥9.9，而这里不需要可合成的音色。
 */
export interface MinimaxAudioClient {
  designVoice(i: { prompt: string; previewText: string; timeoutMs?: number }): Promise<{ voiceId: string; audio: Buffer }>
}

export interface MinimaxAudioOptions {
  apiKey: string
  baseUrl: string
  fetchImpl?: typeof fetch
  /** 测试注入：退避等待 */
  sleep?: (ms: number) => Promise<void>
  /** 最多重试次数（默认 2，即最多 3 次请求） */
  maxRetries?: number
}

export interface MinimaxErrorInfo {
  message: string
  hint?: string
  retryable: boolean
  /** 重试退避（毫秒），仅可重试错误有值 */
  backoffMs?: number
}

/** 错误码 → 中文可执行提示。见《音色设计接入指南》4.5。 */
export const MINIMAX_ERRORS: Readonly<Record<string, MinimaxErrorInfo>> = {
  '1001': { message: '音色接口超时', retryable: true, backoffMs: 1000 },
  '1002': { message: '音色接口限流（20 RPM），请稍后重试', retryable: true, backoffMs: 1000 },
  '1039': { message: '音色接口限流（20 RPM），请稍后重试', retryable: true, backoffMs: 3000 },
  '1004': {
    message: '音色接口鉴权失败：Key 与区域不匹配',
    hint: '到设置页确认 MiniMax 区域（大陆 key 用 minimax-cn，海外 key 用 minimax-intl）',
    retryable: false
  },
  '2049': {
    message: '音色接口区域不匹配',
    hint: '到设置页切换 MiniMax 区域，key 与接口域名必须同区',
    retryable: false
  },
  '1008': { message: 'MiniMax 账户余额不足', hint: '到 MiniMax 控制台充值后重试', retryable: false },
  '1013': { message: '音色接口服务端内部错误', retryable: true, backoffMs: 1000 },
  '1027': { message: '音色描述内容异常，请改写 prompt 后重试', retryable: false },
  '2013': { message: '音色接口参数不合法', retryable: false },
  '2038': {
    message: '未开通音色设计权限（多为账号未实名）',
    hint: '到 MiniMax 控制台完成实名认证后再试',
    retryable: false
  },
  '1042': { message: '试听文本含非法字符，请修改 previewText', retryable: false }
}

function errorFor(info: MinimaxErrorInfo): AppError {
  const errCode = /参数|非法字符/.test(info.message) ? 'VALIDATION' : 'PROVIDER_ERROR'
  return appError('run', errCode, info.message, {
    retryable: info.retryable,
    ...(info.hint ? { hints: [info.hint] } : {})
  })
}

function minimaxError(code: string, statusMsg: string): { error: AppError; retryable: boolean; backoffMs: number } {
  const known = MINIMAX_ERRORS[code]
  const info: MinimaxErrorInfo = known ?? {
    message: `音色接口返回错误 ${code}：${statusMsg || '未知原因'}`,
    retryable: false
  }
  return { error: errorFor(info), retryable: info.retryable, backoffMs: info.backoffMs ?? 0 }
}

/**
 * hex → Buffer。trial_audio 是 hex，不是 base64：先校验再解码，非法时中止且不落盘。
 */
export function hexToBuffer(hex: unknown): Buffer {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw appError('run', 'PROVIDER_ERROR', '音色接口返回的音频不是合法 hex，已中止')
  }
  return Buffer.from(hex, 'hex')
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export function createMinimaxAudio(opts: MinimaxAudioOptions): MinimaxAudioClient {
  const fetchImpl = opts.fetchImpl ?? fetch
  const sleep = opts.sleep ?? defaultSleep
  const maxRetries = Math.max(0, opts.maxRetries ?? 2)
  const base = opts.baseUrl.replace(/\/+$/, '')

  type Attempt =
    | { ok: true; voiceId: string; audio: Buffer }
    | { ok: false; error: AppError; retryable: boolean; backoffMs: number }

  async function once(body: unknown, timeoutMs: number): Promise<Attempt> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetchImpl(`${base}/voice_design`, {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      if (!res.ok) {
        const text = await res.text().catch(() => '')
        if (res.status === 429) {
          const mapped = minimaxError('1002', 'HTTP 429')
          return { ok: false, ...mapped }
        }
        if (res.status === 401 || res.status === 403) {
          return {
            ok: false,
            error: appError('auth', 'AUTH', `音色接口鉴权失败（HTTP ${res.status}）`, {
              hints: ['到设置页检查 MiniMax Key 是否有效、区域是否匹配'],
              cause: text.slice(0, 300)
            }),
            retryable: false,
            backoffMs: 0
          }
        }
        return {
          ok: false,
          error: appError('run', 'PROVIDER_ERROR', `音色接口请求失败（HTTP ${res.status}）`, {
            cause: text.slice(0, 300)
          }),
          retryable: false,
          backoffMs: 0
        }
      }
      const json = (await res.json()) as {
        voice_id?: unknown
        trial_audio?: unknown
        base_resp?: { status_code?: unknown; status_msg?: unknown }
      }
      // HTTP 200 不代表成功，必须判 base_resp.status_code
      const rawCode = json.base_resp?.status_code ?? -1
      const statusCode = typeof rawCode === 'number' ? rawCode : Number(rawCode)
      if (statusCode !== 0) {
        const mapped = minimaxError(String(statusCode), String(json.base_resp?.status_msg ?? ''))
        return { ok: false, ...mapped }
      }
      const voiceId = typeof json.voice_id === 'string' ? json.voice_id.trim() : ''
      if (!voiceId) {
        return {
          ok: false,
          error: appError('run', 'PROVIDER_ERROR', '音色接口返回缺少 voice_id'),
          retryable: false,
          backoffMs: 0
        }
      }
      // 先校验 hex，再解码；非法时抛错且不写文件
      const audio = hexToBuffer(json.trial_audio)
      return { ok: true, voiceId, audio }
    } catch (e) {
      const aborted = e instanceof Error && (e.name === 'AbortError' || /abort/i.test(e.message))
      if (aborted) {
        const mapped = minimaxError('1001', 'timeout')
        return { ok: false, ...mapped }
      }
      // 抛出的 AppError（例如 hex 非法）不再重试
      if (e && typeof e === 'object' && 'stage' in e && 'code' in e) {
        return { ok: false, error: e as AppError, retryable: false, backoffMs: 0 }
      }
      const error = appError('run', 'PROVIDER_ERROR', `音色接口网络错误：${e instanceof Error ? e.message : String(e)}`, {
        retryable: true
      })
      return { ok: false, error, retryable: true, backoffMs: 1000 }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async designVoice({ prompt, previewText, timeoutMs }) {
      const body = { prompt, preview_text: previewText }
      let last: Attempt | null = null
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        last = await once(body, timeoutMs ?? 60_000)
        if (last.ok) return { voiceId: last.voiceId, audio: last.audio }
        if (!last.retryable || attempt === maxRetries) break
        await sleep(last.backoffMs || 1000)
      }
      throw last && !last.ok ? last.error : appError('run', 'PROVIDER_ERROR', '音色设计失败')
    }
  }
}
