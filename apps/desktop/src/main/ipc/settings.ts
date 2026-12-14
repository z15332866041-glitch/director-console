import { z } from 'zod'
import { IPC, ProviderIdSchema } from '@dc/contracts'
import { LLM_PRESETS, providerCatalog } from '@dc/adapters'
import { register } from './register'
import type { SecretService } from '../services/secretService'
import type { LlmConfig, LlmConfigService } from '../services/llmConfigService'

const setSchema = z.object({
  provider: ProviderIdSchema,
  key: z.string().min(8)
})
const providerSchema = z.object({ provider: ProviderIdSchema })

export function registerSettingsChannels(
  svc: SecretService,
  llmConfig?: LlmConfigService,
  onLlmSaved?: (cfg: LlmConfig) => void
): void {
  register(IPC.settings.listKeys, z.undefined(), () => svc.list())
  register(IPC.settings.setKey, setSchema, (input) => svc.set(input.provider, input.key))
  register(IPC.settings.deleteKey, providerSchema, (input) => svc.remove(input.provider))
  register(IPC.settings.testKey, providerSchema, (input) => svc.test(input.provider))
  register(IPC.settings.getLlm, z.undefined(), () => llmConfig!.get())
  register(IPC.settings.llmPresets, z.undefined(), () => LLM_PRESETS)
  register(IPC.settings.providerCatalog, z.undefined(), () => providerCatalog())
  register(
    IPC.settings.setLlm,
    z.object({
      provider: ProviderIdSchema.optional(),
      baseUrl: z.string().min(1).optional(),
      model: z.string().min(1).optional(),
      vlmModel: z.string().optional(),
      headers: z.record(z.string(), z.string()).optional(),
      proxy: z.string().optional(),
      imageProvider: z.string().min(1).optional(),
      imageModel: z.string().optional(),
      imageBaseUrl: z.string().optional(),
      imageHeaders: z.record(z.string(), z.string()).optional(),
      imageKeyProvider: ProviderIdSchema.optional(),
      videoProvider: z.string().min(1).optional(),
      videoBaseUrl: z.string().optional(),
      videoHeaders: z.record(z.string(), z.string()).optional(),
      videoKeyProvider: ProviderIdSchema.optional(),
      videoInstanceType: z.enum(['default', 'plus', 'ultra']).optional(),
      videoDynamicPruneSlots: z.boolean().optional(),
      audioProvider: z.string().min(1).optional(),
      audioBaseUrl: z.string().optional()
    }),
    (input) => {
      const saved = llmConfig!.set(input)
      onLlmSaved?.(saved)
      return saved
    }
  )
}
