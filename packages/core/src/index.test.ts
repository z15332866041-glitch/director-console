import { describe, expect, it } from 'vitest'
import { CORE_VERSION, ping } from './index'

describe('core smoke', () => {
  it('exposes version', () => {
    expect(CORE_VERSION).toBe('0.1.0')
  })

  it('pings', () => {
    expect(ping()).toBe('pong')
  })
})
