import { describe, expect, it } from 'vitest'
import { parseHash, routeHref } from './router'

describe('router', () => {
  it('parses known routes', () => {
    expect(parseHash('#/script')).toBe('script')
    expect(parseHash('#prompt')).toBe('prompt')
  })

  it('falls back to home', () => {
    expect(parseHash('')).toBe('home')
    expect(parseHash('#/nope')).toBe('home')
    expect(parseHash('#/script?x=1')).toBe('script')
  })

  it('builds hrefs', () => {
    expect(routeHref('assets')).toBe('#/assets')
  })
})
