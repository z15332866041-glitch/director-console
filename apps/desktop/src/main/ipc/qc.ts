import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { QcService } from '../services/qcService'

export function registerQcChannels(svc: QcService): void {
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
}
