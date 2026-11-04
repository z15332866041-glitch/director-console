import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { ExportService } from '../services/exportService'

export function registerExportChannels(svc: ExportService): void {
  register(IPC.export.deliverables, z.object({ projectPath: z.string().min(1) }), ({ projectPath }) =>
    svc.deliverables({ projectPath })
  )
}
