import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { QcService } from '../services/qcService'
import type { VlmService } from '../services/vlmService'

export function registerQcChannels(svc: QcService, vlm?: VlmService, getAnalyzer?: () => (input: { images: string[] }) => Promise<{ ok: true; data: unknown[] } | { ok: false; error: unknown }>): void {
  register(
    IPC.qc.ocrCheck,
    z.object({ projectPath: z.string().min(1), json: z.string().min(2) }),
    (input) => svc.ocrCheck(input)
  )
  register(
    IPC.qc.faceCheck,
    z.object({ projectPath: z.string().min(1), json: z.string().min(2) }),
    (input) => svc.faceCheck(input)
  )
  register(
    IPC.qc.setVlm,
    z.object({ projectPath: z.string().min(1), enabled: z.boolean(), costPerCheck: z.number().nonnegative().optional() }),
    (input) => vlm!.setEnabled(input)
  )
  register(
    IPC.qc.vlmCheck,
    z.object({ projectPath: z.string().min(1), images: z.array(z.string()).min(1) }),
    (input) => vlm!.check({ ...input, analyze: getAnalyzer!() as never })
  )
}
