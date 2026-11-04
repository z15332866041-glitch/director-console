import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { DiagnosticsService } from '../services/diagnosticsService'

export function registerDiagnosticsChannels(svc: DiagnosticsService): void {
  register(IPC.diagnostics.run, z.object({ projectPath: z.string().optional() }), (input) => svc.run(input))
  register(IPC.diagnostics.export, z.object({ projectPath: z.string().optional() }), (input) => svc.exportBundle(input))
}
