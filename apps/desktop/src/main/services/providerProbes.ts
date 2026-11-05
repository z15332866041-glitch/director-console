import { randomUUID } from 'node:crypto'
import { findImageProvider, findVideoProvider } from '@dc/adapters'
import type { ProviderId } from '@dc/contracts'
import type { LlmConfig } from './llmConfigService'
import type { Probe } from './secretService'

export interface ProviderProbeDeps {
  getConfig: () => LlmConfig
  fetchImpl: typeof fetch
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`
}

/**
 * 连通性探测：地址一律取当前配置，不写死域名。
 * Agnes 探测打生图配置的 imageBaseUrl(/models)，RunningHub 探测打生视频配置的 videoBaseUrl。
 */
export function createProviderProbes(deps: ProviderProbeDeps): Partial<Record<ProviderId, Probe>> {
  const { getConfig, fetchImpl } = deps

  return {
    agnes: async (key) => {
      const cfg = getConfig()
      const image = findImageProvider(cfg.imageProvider)
      const started = Date.now()
      try {
        const res = await fetchImpl(joinUrl(cfg.imageBaseUrl, '/models'), {
          headers: { authorization: `Bearer ${key}`, ...cfg.imageHeaders }
        })
        return {
          ok: res.ok,
          message: res.ok ? `${image.label} 鉴权通过` : `${image.label} 鉴权失败（${res.status}）`,
          latencyMs: Date.now() - started
        }
      } catch (e) {
        return { ok: false, message: `${image.label} 网络错误：${e instanceof Error ? e.message : String(e)}` }
      }
    },

    openai: async (key) => {
      const cfg = getConfig()
      const started = Date.now()
      try {
        const res = await fetchImpl(joinUrl(cfg.baseUrl, '/models'), {
          headers: {
            authorization: `Bearer ${key}`,
            ...(cfg.headers ?? {}),
            ...(cfg.baseUrl.includes('opencode.ai') ? { 'x-opencode-session': randomUUID() } : {})
          }
        })
        return {
          ok: res.ok,
          message: res.ok ? `LLM 鉴权通过（${cfg.model}）` : `LLM 鉴权失败（${res.status}）`,
          latencyMs: Date.now() - started
        }
      } catch (e) {
        return { ok: false, message: `LLM 网络错误：${e instanceof Error ? e.message : String(e)}` }
      }
    },

    runninghub: async (key) => {
      const cfg = getConfig()
      const video = findVideoProvider(cfg.videoProvider)
      const started = Date.now()
      try {
        const res = await fetchImpl(joinUrl(cfg.videoBaseUrl, '/task/openapi/status'), {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...cfg.videoHeaders },
          body: JSON.stringify({ apiKey: key, taskId: '0' })
        })
        return {
          ok: res.status === 200,
          message:
            res.status === 200
              ? `${video.label} 鉴权通过`
              : res.status === 401 || res.status === 403
                ? `${video.label} Key 无效`
                : `${video.label} 返回 ${res.status}`,
          latencyMs: Date.now() - started
        }
      } catch (e) {
        return { ok: false, message: `${video.label} 网络错误：${e instanceof Error ? e.message : String(e)}` }
      }
    },

    jimeng: async () => ({ ok: false, message: '即梦暂未接入在线 API：视频在本机导入，无需 Key' }),
    seedance: async () => ({ ok: false, message: 'Seedance 暂未接入在线 API：视频在本机导入，无需 Key' })
  }
}
