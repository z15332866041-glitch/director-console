import { BrowserWindow, dialog } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import { withDialogGate } from './dialogGate'
import type { VoiceService } from '../services/voiceService'
import type { VoiceDesignService } from '../services/voiceDesignService'
import type { AudioAssignService } from '../services/audioAssignService'
import type { AudioExportService } from '../services/audioExportService'

const project = z.object({ projectPath: z.string().min(1) })

const AUDIO_FILTERS: OpenDialogOptions['filters'] = [
  { name: '音频', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg', 'aac'] }
]

async function showAudioDialog(options: OpenDialogOptions): Promise<string[]> {
  return withDialogGate(async () => {
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (win) win.focus()
    const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return r.canceled ? [] : r.filePaths
  })
}

export function registerVoiceChannels(
  svc: VoiceService,
  assign?: AudioAssignService,
  exporter?: AudioExportService,
  design?: VoiceDesignService
): void {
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
    project.extend({
      segmentNo: z.number().int().positive(),
      episodeId: z.string().min(1).optional(),
      target,
      profileId: z.string().optional()
    }),
    (input) => assign!.allocateSegment(input)
  )
  register(IPC.voice.allocateAll, project.extend({ target, profileId: z.string().optional() }), (input) =>
    assign!.allocateAll(input)
  )
  register(IPC.voice.exportAudio, project.extend({ target }), (input) => exporter!.exportTracks(input))
  if (design) {
    // 音色设计（参考音生成）：只做试听音频，不做合成、不激活
    register(IPC.voice.designPropose, project.extend({ characterId: z.string().min(1) }), (input) => design.propose(input))
    register(
      IPC.voice.design,
      project.extend({
        characterId: z.string().min(1),
        prompt: z.string().min(20).max(300),
        previewText: z.string().min(10).max(120),
        count: z.number().int().min(1).max(3).default(3),
        /** 只用于用量台账归属；不传 = 无集上下文 */
        episodeId: z.string().min(1).optional()
      }),
      (input) => design.design(input)
    )
    register(
      IPC.voice.designAdopt,
      project.extend({ candidateId: z.string().min(1), durationSec: z.number().min(2).max(15) }),
      (input) => design.adopt(input)
    )
    register(IPC.voice.designDiscard, project.extend({ candidateId: z.string().min(1) }), (input) => design.discard(input))
    register(IPC.voice.designList, project.extend({ characterId: z.string().optional() }), (input) => design.list(input))
    register(IPC.voice.designPrune, project, (input) => design.prune(input))
  }
}
