import { appError } from '@dc/contracts'
import type { ProviderId } from '@dc/contracts'
import { createOpenAiImage } from './image/openai'
import { createAgnesImage } from './image/agnes'
import type { ImageProvider } from './image/openai'
import { createRunningHubClient } from './runninghub/client'
import type { RunningHubClient } from './runninghub/client'

/**
 * 供应商注册表：UI 与后端唯一的数据源。
 * 新增供应商 = 在下面的列表里加一条 + 实现对应 protocol 的适配器；
 * 业务代码（main 服务、设置页）只认 id/protocol，不再出现域名或模型名。
 */

/** 生图协议：决定使用哪个适配器实现 */
export type ImageProtocol = 'openai-images' | 'agnes-native'
/** 生视频协议：决定使用哪个适配器实现 */
export type VideoProtocol = 'runninghub'

/** 密钥持有方（与 contracts 的 ProviderId 对齐，便于复用本机密钥库） */
export interface KeyProviderEntry {
  id: ProviderId
  label: string
}

export interface ImageProviderEntry {
  id: string
  label: string
  protocol: ImageProtocol
  defaultBaseUrl: string
  defaultModel: string
  models: string[]
  /** 缺省时使用的密钥来源 */
  keyProvider: ProviderId
  /** keyProvider 未保存密钥时按顺序回退 */
  keyFallbacks: ProviderId[]
}

export interface VideoProviderEntry {
  id: string
  label: string
  protocol: VideoProtocol
  defaultBaseUrl: string
  /** 缺省时使用的密钥来源 */
  keyProvider: ProviderId
  /** keyProvider 未保存密钥时按顺序回退 */
  keyFallbacks: ProviderId[]
}

/** 本机密钥库里展示用的供应商名称 */
export const KEY_PROVIDERS: readonly KeyProviderEntry[] = [
  { id: 'openai', label: 'OpenAI' },
  { id: 'agnes', label: 'Agnes' },
  { id: 'runninghub', label: 'RunningHub' },
  { id: 'seedance', label: 'Seedance' },
  { id: 'jimeng', label: '即梦' }
]

/**
 * 生图供应商。默认值仅供首次启动/缺省配置使用。
 * keyFallbacks 只在配置里没有显式 keyProvider 时生效。
 */
export const IMAGE_PROVIDERS: readonly ImageProviderEntry[] = [
  {
    id: 'agnes',
    label: 'Agnes',
    protocol: 'agnes-native',
    defaultBaseUrl: 'https://api.agnes-ai.cn/v1',
    defaultModel: 'agnes-image-2.5-flash',
    models: ['agnes-image-2.5-flash', 'agnes-image-2.1-flash'],
    keyProvider: 'agnes',
    keyFallbacks: ['openai']
  },
  {
    id: 'agnes-gateway',
    label: 'Agnes 网关（仅文生图）',
    protocol: 'openai-images',
    defaultBaseUrl: 'https://apihub.agnes-ai.com/v1',
    defaultModel: 'agnes-image-2.1-flash',
    models: ['agnes-image-2.1-flash'],
    keyProvider: 'agnes',
    keyFallbacks: ['openai']
  },
  {
    id: 'openai-images',
    label: 'OpenAI 兼容',
    protocol: 'openai-images',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-image-1',
    models: ['gpt-image-1'],
    keyProvider: 'openai',
    keyFallbacks: []
  }
]

/** 生视频供应商。目前只有 RunningHub，新增时只在这里追加。 */
export const VIDEO_PROVIDERS: readonly VideoProviderEntry[] = [
  {
    id: 'runninghub',
    label: 'RunningHub',
    protocol: 'runninghub',
    defaultBaseUrl: 'https://www.runninghub.cn',
    keyProvider: 'runninghub',
    keyFallbacks: []
  }
]

export const DEFAULT_IMAGE_PROVIDER_ID = IMAGE_PROVIDERS[0]!.id
export const DEFAULT_VIDEO_PROVIDER_ID = VIDEO_PROVIDERS[0]!.id

function findById<T extends { id: string }>(list: readonly T[], id: string | null | undefined): T | undefined {
  return id ? list.find((entry) => entry.id === id) : undefined
}

/** 未知 id 时回退到注册表首项（读旧配置/首次启动）。新增校验请用 hasImageProvider。 */
export function findImageProvider(id?: string | null): ImageProviderEntry {
  return findById(IMAGE_PROVIDERS, id) ?? IMAGE_PROVIDERS[0]!
}

export function findVideoProvider(id?: string | null): VideoProviderEntry {
  return findById(VIDEO_PROVIDERS, id) ?? VIDEO_PROVIDERS[0]!
}

export function hasImageProvider(id: string): boolean {
  return IMAGE_PROVIDERS.some((entry) => entry.id === id)
}

export function hasVideoProvider(id: string): boolean {
  return VIDEO_PROVIDERS.some((entry) => entry.id === id)
}

/** 配置里显式指定 keyProvider 时只用它；否则按注册表默认 + 回退链。 */
export function imageKeyProviders(entry: ImageProviderEntry, explicit?: ProviderId | null): ProviderId[] {
  if (explicit) return [explicit]
  return [entry.keyProvider, ...entry.keyFallbacks]
}

export function videoKeyProviders(entry: VideoProviderEntry, explicit?: ProviderId | null): ProviderId[] {
  if (explicit) return [explicit]
  return [entry.keyProvider, ...entry.keyFallbacks]
}

export function keyProviderLabel(id: ProviderId): string {
  return KEY_PROVIDERS.find((entry) => entry.id === id)?.label ?? id
}

export interface ImageAdapterOptions {
  baseUrl: string
  model: string
  apiKey: string
  headers?: Record<string, string>
  timeoutMs?: number
  fetchImpl?: typeof fetch
}

export interface VideoAdapterOptions {
  baseUrl: string
  apiKey: string
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
}

/** 协议 → 适配器。新增供应商只需在这里补一个 case + 实现适配器。 */
export function createImageProvider(entry: ImageProviderEntry, opts: ImageAdapterOptions): ImageProvider {
  switch (entry.protocol) {
    case 'openai-images':
      return createOpenAiImage({ ...opts, id: entry.id })
    case 'agnes-native':
      return createAgnesImage({ ...opts, id: entry.id })
  }
  throw appError('validate', 'VALIDATION', `未知的生图协议：${String(entry.protocol)}`)
}

export function createVideoProvider(entry: VideoProviderEntry, opts: VideoAdapterOptions): RunningHubClient {
  switch (entry.protocol) {
    case 'runninghub':
      return createRunningHubClient(opts)
  }
  throw appError('validate', 'VALIDATION', `未知的生视频协议：${String(entry.protocol)}`)
}

export interface ProviderCatalog {
  image: ImageProviderEntry[]
  video: VideoProviderEntry[]
  keyProviders: KeyProviderEntry[]
}

/** 给设置页的只读快照 */
export function providerCatalog(): ProviderCatalog {
  return {
    image: IMAGE_PROVIDERS.map((entry) => ({ ...entry, models: [...entry.models], keyFallbacks: [...entry.keyFallbacks] })),
    video: VIDEO_PROVIDERS.map((entry) => ({ ...entry, keyFallbacks: [...entry.keyFallbacks] })),
    keyProviders: KEY_PROVIDERS.map((entry) => ({ ...entry }))
  }
}
