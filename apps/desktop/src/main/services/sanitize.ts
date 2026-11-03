import { redact, redactFields } from '../log/redact'

export function sanitizeForExport(value: unknown): unknown {
  return redactFields(value)
}

export function sanitizeText(text: string): string {
  return redact(text)
}
