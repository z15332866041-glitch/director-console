const PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._-]+/gi,
  /C:\\Users\\[^\\\s"']+/gi
]

export function redact(text: string): string {
  let out = text
  for (const p of PATTERNS) out = out.replace(p, '***')
  return out
}

const SECRET_KEYS = new Set(['apikey', 'api_key', 'token', 'password', 'secret', 'authorization'])

export function redactFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactFields)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEYS.has(k.toLowerCase()) ? '***' : redactFields(v)
    }
    return out
  }
  if (typeof value === 'string') return redact(value)
  return value
}
