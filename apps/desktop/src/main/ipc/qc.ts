import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { QcService } from '../services/qcService'
import type { VlmService } from '../services/vlmService'
import type { OcrService } from '../services/ocrService'
import type { FaceService } from '../services/faceService'

export function registerQcChannels(svc: QcService, vlm?: VlmService, ocr?: OcrService, face?: FaceService, getAnalyzer?: () => (input: { images: string[] }) => Promise<{ ok: true; data: unknown[] } | { ok: false; error: unknown }>): void {
  register(
    IPC.qc.ocrCheck,
    z.object({ projectPath: z.string().min(1), json: z.string().min(2) }),
    (input) => svc.ocrCheck(input)
  )
  register(
    IPC.qc.ocrImage,
    z.object({ projectPath: z.string().min(1), imagePath: z.string().min(1) }),
    ({ imagePath }) => ocr!.recognize({ imagePath })
  )
  register(
    IPC.qc.ocrVideo,
    z.object({ projectPath: z.string().min(1), videoPath: z.string().min(1), fps: z.number().positive().optional() }),
    ({ videoPath, fps }) => ocr!.recognizeVideo({ videoPath, fps })
  )
  register(
    IPC.qc.faceCompare,
    z.object({ projectPath: z.string().min(1), a: z.string().min(1), b: z.string().min(1) }),
    ({ a, b }) => face!.compare({ a, b })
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
