import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { appError, ProviderIdSchema } from '@dc/contracts'
import type { KeyTestResult, ProviderId, SecretInfo } from '@dc/contracts'

export interface CryptoPort {
  available(): boolean
  encrypt(plain: string): string
  decrypt(cipher: string): string
}

export type Probe = (key: string) => Promise<{ ok: boolean; message: string; latencyMs?: number }>

interface StoredSecret {
  cipher: string
  updatedAt: string
}

type SecretsFile = Partial<Record<ProviderId, StoredSecret>>

export interface SecretService {
  list(): SecretInfo[]
  set(provider: ProviderId, key: string): SecretInfo
  remove(provider: ProviderId): void
  has(provider: ProviderId): boolean
  get(provider: ProviderId): string | null
  test(provider: ProviderId): Promise<KeyTestResult>
}

function tail4(key: string): string {
  return key.slice(-4)
}

function readFile(filePath: string): SecretsFile {
  if (!existsSync(filePath)) return {}
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf-8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return raw as SecretsFile
  } catch {
    return {}
  }
}

function writeFile(filePath: string, data: SecretsFile): void {
  mkdirSync(dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf-8')
  renameSync(tmp, filePath)
}

export function createSecretService(opts: {
  filePath: string
  crypto: CryptoPort
  probes?: Partial<Record<ProviderId, Probe>>
}): SecretService {
  function ensureAvailable(): void {
    if (!opts.crypto.available()) {
      throw appError('local', 'SECRET_STORAGE_UNAVAILABLE', '系统加密不可用，拒绝明文保存')
    }
  }

  return {
    list() {
      const data = readFile(opts.filePath)
      return Object.entries(data)
        .filter(([, v]) => typeof v?.cipher === 'string')
        .map(([provider, v]) => {
          try {
            const plain = opts.crypto.decrypt(v.cipher)
            return {
              provider: provider as ProviderId,
              tail4: tail4(plain),
              updatedAt: v.updatedAt
            }
          } catch {
            return { provider: provider as ProviderId, tail4: '????', updatedAt: v.updatedAt }
          }
        })
    },

    set(provider, key) {
      ProviderIdSchema.parse(provider)
      const trimmed = key.trim()
      if (trimmed.length < 8 || trimmed.length > 500) {
        throw appError('validate', 'VALIDATION', 'Key 长度需在 8–500 之间')
      }
      if (/\s/.test(trimmed)) throw appError('validate', 'VALIDATION', 'Key 不能包含空白字符')
      ensureAvailable()
      const cipher = opts.crypto.encrypt(trimmed)
      const data = readFile(opts.filePath)
      data[provider] = { cipher, updatedAt: new Date().toISOString() }
      writeFile(opts.filePath, data)
      return { provider, tail4: tail4(trimmed), updatedAt: data[provider].updatedAt }
    },

    remove(provider) {
      const data = readFile(opts.filePath)
      delete data[provider]
      writeFile(opts.filePath, data)
    },

    has(provider) {
      return typeof readFile(opts.filePath)[provider]?.cipher === 'string'
    },

    get(provider) {
      const entry = readFile(opts.filePath)[provider]
      if (!entry) return null
      try {
        return opts.crypto.decrypt(entry.cipher)
      } catch {
        throw appError('local', 'SECRET_CORRUPTED', '密钥无法解密，请重新填写')
      }
    },

    async test(provider) {
      const key = this.get(provider)
      if (!key) return { ok: false, message: '尚未保存该供应商的 Key' }
      const probe = opts.probes?.[provider]
      if (!probe) {
        return { ok: false, message: '连通性测试将在 025/028 接入供应商后启用（当前仅校验格式）' }
      }
      const started = Date.now()
      const r = await probe(key)
      return { ok: r.ok, latencyMs: r.latencyMs ?? Date.now() - started, message: r.message }
    }
  }
}
