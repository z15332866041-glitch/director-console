import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { appError, ProviderIdSchema } from '@dc/contracts'
import type { ProviderId } from '@dc/contracts'
import {
  DEFAULT_AUDIO_PROVIDER_ID,
  DEFAULT_IMAGE_PROVIDER_ID,
  DEFAULT_VIDEO_PROVIDER_ID,
  findAudioProvider,
  findImageProvider,
  findPreset,
  findVideoProvider,
  hasAudioProvider,
  hasImageProvider,
  hasVideoProvider
} from '@dc/adapters'
import type { RunningHubInstanceType } from '@dc/adapters'
import type { CryptoPort } from './secretService'

/**
 * 供应商配置：文本 / 生图 / 生视频 / 音色设计四块，全部配置驱动。
 * 域名与模型名只允许出现在 @dc/adapters 的注册表默认值里；
 * 这里只负责持久化、校验和旧文件兼容。
 */
export interface LlmConfig {
  provider: ProviderId
  baseUrl: string
  model: string
  /** 视觉检查专用模型；留空则复用 model */
  vlmModel?: string
  headers: Record<string, string>
  proxy?: string
  imageProvider: string
  imageBaseUrl: string
  imageModel: string
  imageHeaders: Record<string, string>
  /** 显式指定的生图密钥来源；缺省时按注册表默认 → 回退链解析 */
  imageKeyProvider?: ProviderId
  videoProvider: string
  videoBaseUrl: string
  videoHeaders: Record<string, string>
  videoKeyProvider?: ProviderId
  /** RunningHub 算力档位：default=24G / plus=48G（推荐）/ ultra=96G */
  videoInstanceType: RunningHubInstanceType
  /** 提交前按实际素材数动态裁掉未用的空图/空音槽位 */
  videoDynamicPruneSlots: boolean
  /** 音色设计供应商（minimax-cn / minimax-intl），密钥固定走 minimax 槽 */
  audioProvider: string
  audioBaseUrl: string
}

export interface LlmConfigService {
  get(): LlmConfig
  set(input: Partial<LlmConfig>): LlmConfig
}

const LLM_PRESET = findPreset('openai')
const IMAGE_DEFAULTS = findImageProvider(DEFAULT_IMAGE_PROVIDER_ID)
const VIDEO_DEFAULTS = findVideoProvider(DEFAULT_VIDEO_PROVIDER_ID)
const AUDIO_DEFAULTS = findAudioProvider(DEFAULT_AUDIO_PROVIDER_ID)

/** 首次启动/配置缺失时的兜底；仍是注册表或预置数据里的值。 */
const DEFAULTS: LlmConfig = {
  provider: 'openai',
  baseUrl: process.env['DC_LLM_BASE_URL'] ?? LLM_PRESET?.baseUrl ?? '',
  model: process.env['DC_LLM_MODEL'] ?? LLM_PRESET?.models[0] ?? '',
  headers: {},
  imageProvider: DEFAULT_IMAGE_PROVIDER_ID,
  imageBaseUrl: process.env['DC_IMAGE_BASE_URL'] ?? IMAGE_DEFAULTS.defaultBaseUrl,
  imageModel: process.env['DC_IMAGE_MODEL'] ?? IMAGE_DEFAULTS.defaultModel,
  imageHeaders: {},
  videoProvider: DEFAULT_VIDEO_PROVIDER_ID,
  videoBaseUrl: process.env['DC_RUNNINGHUB_BASE'] ?? VIDEO_DEFAULTS.defaultBaseUrl,
  videoHeaders: {},
  videoInstanceType:
    process.env['DC_RUNNINGHUB_INSTANCE_TYPE'] === 'default' ||
    process.env['DC_RUNNINGHUB_INSTANCE_TYPE'] === 'ultra'
      ? process.env['DC_RUNNINGHUB_INSTANCE_TYPE']
      : 'plus',
  videoDynamicPruneSlots: process.env['DC_RUNNINGHUB_DYNAMIC_PRUNE'] !== 'false',
  audioProvider: DEFAULT_AUDIO_PROVIDER_ID,
  audioBaseUrl: process.env['DC_MINIMAX_BASE_URL'] ?? AUDIO_DEFAULTS.defaultBaseUrl
}

interface StoredConfig {
  vlmModel?: unknown
  provider?: unknown
  baseUrl?: unknown
  model?: unknown
  proxy?: unknown
  imageProvider?: unknown
  imageBaseUrl?: unknown
  imageModel?: unknown
  imageKeyProvider?: unknown
  videoProvider?: unknown
  videoBaseUrl?: unknown
  videoKeyProvider?: unknown
  videoInstanceType?: unknown
  videoDynamicPruneSlots?: unknown
  audioProvider?: unknown
  audioBaseUrl?: unknown
  headersCipher?: unknown
  imageHeadersCipher?: unknown
  videoHeadersCipher?: unknown
}

function defaults(): LlmConfig {
  return { ...DEFAULTS, headers: {}, imageHeaders: {}, videoHeaders: {} }
}

/** 旧版本只存了 imageModel/imageBaseUrl/videoBaseUrl，缺失时按注册表默认补齐。 */
function text(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback
}

function instanceTypeOrDefault(value: unknown, fallback: RunningHubInstanceType): RunningHubInstanceType {
  return value === 'default' || value === 'plus' || value === 'ultra' ? value : fallback
}

function keyProviderOrNull(value: unknown): ProviderId | undefined {
  return ProviderIdSchema.safeParse(value).success ? (value as ProviderId) : undefined
}

function decryptHeaders(cipher: unknown, crypto?: CryptoPort): Record<string, string> {
  if (typeof cipher !== 'string' || !cipher || !crypto?.available()) return {}
  try {
    const parsed: unknown = JSON.parse(crypto.decrypt(cipher))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function encryptHeaders(headers: Record<string, string>, label: string, crypto?: CryptoPort): string | null {
  if (!Object.keys(headers).length) return null
  if (!crypto?.available()) {
    throw appError('local', 'SECRET_STORAGE_UNAVAILABLE', `系统加密不可用，拒绝明文保存${label}`)
  }
  return crypto.encrypt(JSON.stringify(headers))
}

function assertHttpUrl(value: string, label: string): void {
  if (!/^https?:\/\//i.test(value)) {
    throw appError('validate', 'VALIDATION', `${label} 必须以 http(s):// 开头`)
  }
}

function assertHeaders(headers: Record<string, string>, label: string): void {
  for (const [key, value] of Object.entries(headers)) {
    if (!key.trim() || typeof value !== 'string') {
      throw appError('validate', 'VALIDATION', `${label}必须是字符串键值对`)
    }
  }
}

export function createLlmConfigService(opts: { filePath: string; crypto?: CryptoPort }): LlmConfigService {
  function read(): LlmConfig {
    if (!existsSync(opts.filePath)) return defaults()
    try {
      const raw = JSON.parse(readFileSync(opts.filePath, 'utf-8')) as StoredConfig
      const image = findImageProvider(typeof raw.imageProvider === 'string' ? raw.imageProvider : DEFAULTS.imageProvider)
      const video = findVideoProvider(typeof raw.videoProvider === 'string' ? raw.videoProvider : DEFAULTS.videoProvider)
      const audio = findAudioProvider(typeof raw.audioProvider === 'string' ? raw.audioProvider : DEFAULTS.audioProvider)
      const imageKeyProvider = keyProviderOrNull(raw.imageKeyProvider)
      const videoKeyProvider = keyProviderOrNull(raw.videoKeyProvider)
      const proxy = text(raw.proxy, '')
      const baseUrl = text(raw.baseUrl, DEFAULTS.baseUrl)
      return {
        provider: keyProviderOrNull(raw.provider) ?? DEFAULTS.provider,
        // 迁移：opencode go 旧地址 /inference/go/openai/v1 是 404，正确为 /inference/go/v1
        baseUrl: baseUrl.replace('/inference/go/openai/v1', '/inference/go/v1'),
        model: text(raw.model, DEFAULTS.model),
        ...(typeof raw.vlmModel === 'string' && raw.vlmModel.trim() ? { vlmModel: raw.vlmModel.trim() } : {}),
        headers: decryptHeaders(raw.headersCipher, opts.crypto),
        ...(proxy ? { proxy } : {}),
        imageProvider:
          image.id === 'agnes' && typeof raw.imageBaseUrl === 'string' && raw.imageBaseUrl.includes('apihub.agnes-ai.com')
            ? 'agnes-gateway'
            : image.id,
        imageBaseUrl: text(raw.imageBaseUrl, image.defaultBaseUrl),
        imageModel: text(raw.imageModel, image.defaultModel),
        imageHeaders: decryptHeaders(raw.imageHeadersCipher, opts.crypto),
        ...(imageKeyProvider ? { imageKeyProvider } : {}),
        videoProvider: video.id,
        videoBaseUrl: text(raw.videoBaseUrl, video.defaultBaseUrl),
        videoHeaders: decryptHeaders(raw.videoHeadersCipher, opts.crypto),
        ...(videoKeyProvider ? { videoKeyProvider } : {}),
        videoInstanceType: instanceTypeOrDefault(raw.videoInstanceType, DEFAULTS.videoInstanceType),
        videoDynamicPruneSlots:
          typeof raw.videoDynamicPruneSlots === 'boolean'
            ? raw.videoDynamicPruneSlots
            : DEFAULTS.videoDynamicPruneSlots,
        audioProvider: audio.id,
        audioBaseUrl: text(raw.audioBaseUrl, audio.defaultBaseUrl)
      }
    } catch {
      return defaults()
    }
  }

  function write(cfg: LlmConfig): void {
    mkdirSync(dirname(opts.filePath), { recursive: true })
    const headersCipher = encryptHeaders(cfg.headers, '请求头', opts.crypto)
    const imageHeadersCipher = encryptHeaders(cfg.imageHeaders, '生图请求头', opts.crypto)
    const videoHeadersCipher = encryptHeaders(cfg.videoHeaders, '生视频请求头', opts.crypto)
    const stored = {
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      vlmModel: cfg.vlmModel ?? '',
      proxy: cfg.proxy ?? '',
      imageProvider: cfg.imageProvider,
      imageBaseUrl: cfg.imageBaseUrl,
      imageModel: cfg.imageModel,
      imageKeyProvider: cfg.imageKeyProvider ?? '',
      videoProvider: cfg.videoProvider,
      videoBaseUrl: cfg.videoBaseUrl,
      videoKeyProvider: cfg.videoKeyProvider ?? '',
      videoInstanceType: cfg.videoInstanceType,
      videoDynamicPruneSlots: cfg.videoDynamicPruneSlots,
      audioProvider: cfg.audioProvider,
      audioBaseUrl: cfg.audioBaseUrl,
      headersCipher,
      imageHeadersCipher,
      videoHeadersCipher
    }
    const tmp = `${opts.filePath}.tmp`
    writeFileSync(tmp, JSON.stringify(stored, null, 2), 'utf-8')
    renameSync(tmp, opts.filePath)
  }

  return {
    get: read,
    set(input) {
      const patch = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<LlmConfig>
      if (patch.imageProvider !== undefined && !hasImageProvider(patch.imageProvider)) {
        throw appError('validate', 'VALIDATION', `未知的生图供应商：${patch.imageProvider}`)
      }
      if (patch.videoProvider !== undefined && !hasVideoProvider(patch.videoProvider)) {
        throw appError('validate', 'VALIDATION', `未知的生视频供应商：${patch.videoProvider}`)
      }
      if (patch.audioProvider !== undefined && !hasAudioProvider(patch.audioProvider)) {
        throw appError('validate', 'VALIDATION', `未知的音色设计供应商：${patch.audioProvider}`)
      }
      const current = read()
      const image = findImageProvider(typeof patch.imageProvider === 'string' ? patch.imageProvider : current.imageProvider)
      const video = findVideoProvider(typeof patch.videoProvider === 'string' ? patch.videoProvider : current.videoProvider)
      const audio = findAudioProvider(typeof patch.audioProvider === 'string' ? patch.audioProvider : current.audioProvider)
      const next: LlmConfig = { ...current, ...patch }

      // 切换供应商且没同时给出地址/模型时，跟随注册表默认值，避免旧地址残留。
      if (patch.imageProvider !== undefined && patch.imageProvider !== current.imageProvider) {
        if (patch.imageBaseUrl === undefined) next.imageBaseUrl = image.defaultBaseUrl
        if (patch.imageModel === undefined) next.imageModel = image.defaultModel
      }
      if (patch.videoProvider !== undefined && patch.videoProvider !== current.videoProvider) {
        if (patch.videoBaseUrl === undefined) next.videoBaseUrl = video.defaultBaseUrl
      }
      if (patch.audioProvider !== undefined && patch.audioProvider !== current.audioProvider) {
        if (patch.audioBaseUrl === undefined) next.audioBaseUrl = audio.defaultBaseUrl
      }
      next.imageProvider = image.id
      next.videoProvider = video.id
      next.audioProvider = audio.id
      next.imageBaseUrl = (next.imageBaseUrl ?? '').trim() || image.defaultBaseUrl
      next.imageModel = (next.imageModel ?? '').trim() || image.defaultModel
      next.videoBaseUrl = (next.videoBaseUrl ?? '').trim() || video.defaultBaseUrl
      next.audioBaseUrl = (next.audioBaseUrl ?? '').trim() || audio.defaultBaseUrl
      next.imageKeyProvider = next.imageKeyProvider ? ProviderIdSchema.parse(next.imageKeyProvider) : undefined
      next.videoKeyProvider = next.videoKeyProvider ? ProviderIdSchema.parse(next.videoKeyProvider) : undefined
      next.videoInstanceType = instanceTypeOrDefault(next.videoInstanceType, current.videoInstanceType)
      next.videoDynamicPruneSlots = Boolean(next.videoDynamicPruneSlots)

      assertHttpUrl(next.baseUrl, 'baseUrl')
      assertHttpUrl(next.imageBaseUrl, '生图接口地址')
      assertHttpUrl(next.videoBaseUrl, '生视频接口地址')
      assertHttpUrl(next.audioBaseUrl, '音色设计接口地址')
      if (!next.model.trim()) throw appError('validate', 'VALIDATION', 'model 不能为空')
      assertHeaders(next.headers, '请求头')
      assertHeaders(next.imageHeaders, '生图请求头')
      assertHeaders(next.videoHeaders, '生视频请求头')
      ProviderIdSchema.parse(next.provider)
      write(next)
      return next
    }
  }
}
