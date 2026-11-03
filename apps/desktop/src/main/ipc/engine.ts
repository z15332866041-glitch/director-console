import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { Sidecar } from '../services/sidecar'

export function registerEngineChannels(getSidecar: () => Sidecar): void {
  register(IPC.engine.ping, z.undefined(), async () => {
    const r = await getSidecar().ping()
    if (!r.ok) throw r.error
    return r.data
  })
}
