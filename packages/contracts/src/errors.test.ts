import { describe, expect, it } from 'vitest'
import { appError, ERROR_HINTS, isAppError, toAppError } from './errors'

describe('AppError', () => {
  it('fills hints and retryable by code', () => {
    const e = appError('queue', 'QUEUE_FULL', '队列已满')
    expect(e.retryable).toBe(true)
    expect(e.hints).toEqual(ERROR_HINTS.QUEUE_FULL)
  })

  it('keeps explicit retryable=false', () => {
    const e = appError('submit', 'QUEUE_FULL', 'x', { retryable: false })
    expect(e.retryable).toBe(false)
  })

  it('wraps unknown errors', () => {
    const e = toAppError(new Error('disk'))
    expect(isAppError(e)).toBe(true)
    expect(e.code).toBe('UNEXPECTED')
    expect(e.message).toBe('disk')
  })

  it('passes through existing AppError', () => {
    const e = appError('auth', 'AUTH', 'bad key')
    expect(toAppError(e)).toBe(e)
  })
})
