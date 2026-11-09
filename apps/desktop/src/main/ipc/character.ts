import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { CharacterService } from '../services/characterService'
import type { CharacterViewService } from '../services/characterViewService'
import { MAX_IMAGE_REFERENCES } from '../services/imageService'
import type { ImageGenProvider } from '../services/imageService'

const importance = z.enum(['lead', 'support', 'npc'])
/** 只产出一张角色设定图；旧客户端发来的 turnaround/portrait 一并映射成 sheet */
const viewVariant = z.enum(['sheet', 'turnaround', 'portrait'])

export function registerCharacterChannels(
  svc: CharacterService,
  views: CharacterViewService,
  getProvider: () => ImageGenProvider
): void {
  register(IPC.character.list, z.object({ projectPath: z.string().min(1) }), (input) => svc.list(input))
  register(
    IPC.character.upsert,
    z.object({
      projectPath: z.string().min(1),
      name: z.string().min(1),
      importance: importance.optional(),
      aliases: z.array(z.string()).optional(),
      appearance: z.string().optional(),
      notes: z.string().optional()
    }),
    (input) => svc.upsert(input)
  )
  register(
    IPC.character.setImportance,
    z.object({ projectPath: z.string().min(1), name: z.string().min(1), importance }),
    (input) => svc.setImportance(input)
  )
  register(
    IPC.character.setNarrator,
    z.object({ projectPath: z.string().min(1), useLead: z.boolean() }),
    (input) => svc.setNarratorUseLead(input)
  )
  register(
    IPC.character.generateViews,
    z.object({
      projectPath: z.string().min(1),
      name: z.string().min(1),
      variant: viewVariant,
      references: z.array(z.string().min(1)).max(MAX_IMAGE_REFERENCES).optional(),
      /** 只用于用量台账归属；不传 = 无集上下文 */
      episodeId: z.string().min(1).optional()
    }),
    (input) => views.generate({ ...input, variant: 'sheet', provider: getProvider() })
  )
  register(IPC.character.remove, z.object({ projectPath: z.string().min(1), id: z.string().min(1) }), (input) => svc.remove(input))
}
