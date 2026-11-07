import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { ReportService } from '../services/reportService'

const project = z.object({ projectPath: z.string().min(1), episodeId: z.string().min(1).optional() })

export function registerReportChannels(svc: ReportService): void {
  register(IPC.report.generate, project, (input) => svc.generate(input))
  register(IPC.report.get, project, (input) => svc.get(input))
}
