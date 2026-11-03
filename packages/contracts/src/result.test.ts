import { describe, expect, it } from 'vitest'
import { appError } from './errors'
import { err, isErr, isOk, ok } from './result'

describe('Result', () => {
  it('narrows ok', () => {
    const r = ok({ value: 1 })
    expect(isOk(r)).toBe(true)
    expect(isErr(r)).toBe(false)
    if (isOk(r)) expect(r.data.value).toBe(1)
  })

  it('narrows err', () => {
    const e = appError('local', 'UNEXPECTED', 'boom')
    const r = err(e)
    expect(isErr(r)).toBe(true)
    if (isErr(r)) expect(r.error.code).toBe('UNEXPECTED')
  })
})
