import { describe, expect, it } from 'vitest'
import { parseHash, parseHashQuery, routeHref } from './router'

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

  it('migrates the old character library route to assets', () => {
    expect(parseHash('#/characters')).toBe('assets')
    expect(parseHash('#/characters?x=1')).toBe('assets')
  })

  it('parses hash query for the assets filter', () => {
    expect(parseHashQuery('#/assets?filter=character')).toEqual({ filter: 'character' })
    expect(parseHashQuery('#/assets')).toEqual({})
  })

  it('builds hrefs', () => {
    expect(routeHref('assets')).toBe('#/assets')
  })
})
