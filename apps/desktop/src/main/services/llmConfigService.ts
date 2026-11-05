import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { appError, ProviderIdSchema } from '@dc/contracts'
import type { ProviderId } from '@dc/contracts'
import type { CryptoPort } from './secretService'

export interface LlmConfig {
  provider: ProviderId
  baseUrl: string
  model: string
  headers: Record<string, string>
  proxy?: string
  imageModel?: string
  imageBaseUrl?: string
}

export interface LlmConfigService {
  get(): LlmConfig
  set(input: Partial<LlmConfig>): LlmConfig
}

const DEFAULTS: LlmConfig = {
  provider: 'openai',
  baseUrl: process.env['DC_LLM_BASE_URL'] ?? 'https://api.openai.com/v1',
  model: process.env['DC_LLM_MODEL'] ?? 'gpt-4o-mini',
  headers: {}
}

export function createLlmConfigService(opts: { filePath: string; crypto?: CryptoPort }): LlmConfigService {
  function read(): LlmConfig {
    if (!existsSync(opts.filePath)) return { ...DEFAULTS, headers: {} }
    try {
      const raw = JSON.parse(readFileSync(opts.filePath, 'utf-8')) as Partial<LlmConfig> & { headersCipher?: string }
      let headers: Record<string, string> = {}
      if (raw.headersCipher && opts.crypto?.available()) {
        try {
          headers = JSON.parse(opts.crypto.decrypt(raw.headersCipher)) as Record<string, string>
        } catch {
          headers = {}
        }
      }
      return {
        provider: ProviderIdSchema.safeParse(raw.provider).success ? (raw.provider as ProviderId) : DEFAULTS.provider,
        baseUrl: typeof raw.baseUrl === 'string' && raw.baseUrl ? raw.baseUrl : DEFAULTS.baseUrl,
        model: typeof raw.model === 'string' && raw.model ? raw.model : DEFAULTS.model,
        ...(typeof raw.proxy === 'string' && raw.proxy ? { proxy: raw.proxy } : {}),
        ...(typeof raw.imageModel === 'string' && raw.imageModel ? { imageModel: raw.imageModel } : {}),
        ...(typeof raw.imageBaseUrl === 'string' && raw.imageBaseUrl ? { imageBaseUrl: raw.imageBaseUrl } : {}),
        headers
      }
    } catch {
      return { ...DEFAULTS, headers: {} }
    }
  }

  function write(cfg: LlmConfig): void {
    mkdirSync(dirname(opts.filePath), { recursive: true })
    const headersCipher = Object.keys(cfg.headers).length
      ? (opts.crypto?.available() ? opts.crypto.encrypt(JSON.stringify(cfg.headers)) : null)
      : null
    if (Object.keys(cfg.headers).length && !headersCipher) {
      throw appError('local', 'SECRET_STORAGE_UNAVAILABLE', '系统加密不可用，拒绝明文保存请求头')
    }
    const stored = {
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      proxy: cfg.proxy ?? '',
      imageModel: cfg.imageModel ?? '',
      imageBaseUrl: cfg.imageBaseUrl ?? '',
      headersCipher
    }
    const tmp = `${opts.filePath}.tmp`
    writeFileSync(tmp, JSON.stringify(stored, null, 2), 'utf-8')
    renameSync(tmp, opts.filePath)
  }

  return {
    get: read,
    set(input) {
      const next = { ...read(), ...input }
      if (!/^https?:\/\//i.test(next.baseUrl)) {
        throw appError('validate', 'VALIDATION', 'baseUrl 必须以 http(s):// 开头')
      }
      if (!next.model.trim()) throw appError('validate', 'VALIDATION', 'model 不能为空')
      for (const [k, v] of Object.entries(next.headers)) {
        if (!k.trim() || typeof v !== 'string') throw appError('validate', 'VALIDATION', '请求头必须是字符串键值对')
      }
      ProviderIdSchema.parse(next.provider)
      write(next)
      return next
    }
  }
}
