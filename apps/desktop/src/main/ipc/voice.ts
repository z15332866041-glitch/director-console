import { BrowserWindow, dialog } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { VoiceService } from '../services/voiceService'
import type { AudioAssignService } from '../services/audioAssignService'
import type { AudioExportService } from '../services/audioExportService'

const project = z.object({ projectPath: z.string().min(1) })

const AUDIO_FILTERS: OpenDialogOptions['filters'] = [
  { name: '音频', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'aac'] }
]

async function showAudioDialog(options: OpenDialogOptions): Promise<string[]> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  return r.canceled ? [] : r.filePaths
}

export function registerVoiceChannels(svc: VoiceService, assign?: AudioAssignService, exporter?: AudioExportService): void {
  register(IPC.voice.list, project, ({ projectPath }) => svc.list({ projectPath }))
  register(IPC.voice.pick, z.object({ multiple: z.boolean().optional() }), ({ multiple }) =>
    showAudioDialog({ properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'], filters: AUDIO_FILTERS })
  )
  register(
    IPC.voice.add,
    project.extend({
      character: z.string().min(1),
      sourcePath: z.string().min(1),
      durationSec: z.number().min(2).max(15),
      isLead: z.boolean().optional(),
      priority: z.number().int().optional(),
      notes: z.string().optional()
    }),
    (input) => svc.add(input)
  )
  register(
    IPC.voice.update,
    project.extend({ id: z.string().min(1), isLead: z.boolean().optional(), priority: z.number().int().optional(), notes: z.string().optional() }),
    (input) => svc.update(input)
  )
  register(IPC.voice.remove, project.extend({ id: z.string().min(1) }), (input) => svc.remove(input))
  const target = z.enum(['h3', 'seedance-2.0', 'seedance-2.5']).optional()
  register(
    IPC.voice.allocate,
    project.extend({ segmentNo: z.number().int().positive(), target, profileId: z.string().optional() }),
    (input) => assign!.allocateSegment(input)
  )
  register(IPC.voice.allocateAll, project.extend({ target, profileId: z.string().optional() }), (input) =>
    assign!.allocateAll(input)
  )
  register(IPC.voice.exportAudio, project.extend({ target }), (input) => exporter!.exportTracks(input))
}
