import { z } from 'zod'
import { IPC, ProviderIdSchema } from '@dc/contracts'
import { register } from './register'
import type { SecretService } from '../services/secretService'

const setSchema = z.object({
  provider: ProviderIdSchema,
  key: z.string().min(8)
})
const providerSchema = z.object({ provider: ProviderIdSchema })

export function registerSettingsChannels(svc: SecretService): void {
  register(IPC.settings.listKeys, z.undefined(), () => svc.list())
  register(IPC.settings.setKey, setSchema, (input) => svc.set(input.provider, input.key))
  register(IPC.settings.deleteKey, providerSchema, (input) => svc.remove(input.provider))
  register(IPC.settings.testKey, providerSchema, (input) => svc.test(input.provider))
}
