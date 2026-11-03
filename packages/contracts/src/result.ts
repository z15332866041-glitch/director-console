import type { CostInfo } from './domain'
import type { AppError } from './errors'

export interface Ok<T> {
  ok: true
  data: T
  cost?: CostInfo
  elapsedMs?: number
}

export interface Err {
  ok: false
  error: AppError
}

export type Result<T> = Ok<T> | Err

export function ok<T>(data: T, extra?: { cost?: CostInfo; elapsedMs?: number }): Ok<T> {
  return { ok: true, data, ...(extra ?? {}) }
}

export function err(error: AppError): Err {
  return { ok: false, error }
}

export function isOk<T>(r: Result<T>): r is Ok<T> {
  return r.ok
}

export function isErr<T>(r: Result<T>): r is Err {
  return !r.ok
}
