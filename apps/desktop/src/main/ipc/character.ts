import { z } from 'zod'
import { IPC } from '@dc/contracts'
import { register } from './register'
import type { CharacterService } from '../services/characterService'

const importance = z.enum(['lead', 'support', 'npc'])

export function registerCharacterChannels(svc: CharacterService): void {
  register(IPC.character.list, z.object({ projectPath: z.string().min(1) }), (input) => svc.list(input))
  register(
    IPC.character.upsert,
    z.object({
      projectPath: z.string().min(1),
      name: z.string().min(1),
      importance: importance.optional(),
      aliases: z.array(z.string()).optional(),
      notes: z.string().optional()
    }),
    (input) => svc.upsert(input)
  )
  register(
    IPC.character.setImportance,
    z.object({ projectPath: z.string().min(1), name: z.string().min(1), importance }),
    (input) => svc.setImportance(input)
  )
  register(IPC.character.remove, z.object({ projectPath: z.string().min(1), id: z.string().min(1) }), (input) => svc.remove(input))
}
