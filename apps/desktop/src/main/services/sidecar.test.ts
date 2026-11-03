import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSidecar } from './sidecar'

const script = join(process.cwd(), '..', '..', 'engine', 'sidecar', 'main.py')

describe('sidecar', () => {
  it('pings and echoes', async () => {
    const sc = createSidecar({ scriptPath: script, timeoutMs: 5000 })
    const ping = await sc.ping()
    expect(ping.ok).toBe(true)
    if (ping.ok) expect(ping.data.pong).toBe(true)
    const echo = await sc.request('echo', { a: 1 })
    expect(echo.ok).toBe(true)
    if (echo.ok) expect(echo.data).toEqual({ a: 1 })
    sc.close()
  })

  it('returns readable error for unknown method', async () => {
    const sc = createSidecar({ scriptPath: script, timeoutMs: 5000 })
    const r = await sc.request('nope')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.message).toContain('unknown method')
    sc.close()
  })
})
