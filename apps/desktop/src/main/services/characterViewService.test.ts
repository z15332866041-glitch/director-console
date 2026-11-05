import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createAssetService } from './assetService'
import { createCharacterService } from './characterService'
import { createCharacterViewService, MAX_DEFAULT_CHARACTER_REFERENCES } from './characterViewService'
import type { ImageGenProvider, ImageGenerateInput, ImageGenerateResult, ImageService } from './imageService'

function fakeImages(): {
  service: ImageService
  calls: ImageGenerateInput[]
  provider: ImageGenProvider
} {
  const calls: ImageGenerateInput[] = []
  const service: ImageService = {
    generate: async (input) => {
      calls.push(input)
      const result: ImageGenerateResult = {
        assetId: 'asset-1',
        path: '资产/generated/fake.png',
        sha256: 'fake',
        references: input.references?.length ?? 0,
        referencesUsed: input.references ?? []
      }
      return result
    }
  }
  const provider: ImageGenProvider = {
    id: 'fake',
    generate: async () => ({ ok: true as const, data: { bytes: Buffer.from([1]), mime: 'image/png' } })
  }
  return { service, calls, provider }
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-charview-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const getDb = (p: string): ReturnType<typeof projects.getDb> => projects.getDb(p)
  const characters = createCharacterService({ getDb })
  characters.upsert({ projectPath: project.path, name: '小明', importance: 'lead', aliases: ['明明', '明哥'] })
  const assets = createAssetService({ getDb })
  const imageFiles: string[] = []
  for (let i = 0; i < 4; i++) {
    const f = join(root, `p-${i}.png`)
    writeFileSync(f, Buffer.from([i + 1]))
    imageFiles.push(f)
    assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: f })
  }
  const fake = fakeImages()
  const views = createCharacterViewService({ getDb, images: fake.service })
  return { root, projects, project, assets, imageFiles, views, ...fake }
}

describe('characterViewService', () => {
  it('generates a turnaround prompt from the character row and default images', async () => {
    const { projects, project, views, calls, provider } = setup()
    const r = await views.generate({ projectPath: project.path, name: '小明', variant: 'turnaround', provider })
    const call = calls[0]
    expect(call?.kind).toBe('character')
    expect(call?.name).toBe('小明')
    expect(call?.prompt).toContain('三视图')
    expect(call?.prompt).toContain('白底')
    expect(call?.prompt).toContain('不含任何文字')
    expect(call?.prompt).toContain('明明')
    expect(call?.prompt).toContain('主角')
    // 默认只取该角色前 3 张已有图当参考
    expect(call?.references).toHaveLength(MAX_DEFAULT_CHARACTER_REFERENCES)
    expect(call?.references?.[0]).toContain('资产')
    expect(call?.references?.[0]).toContain('小明')
    expect(r.assetId).toBe('asset-1')
    projects.close({ path: project.path })
  })

  it('puts user-picked references first and keeps the portrait template', async () => {
    const { root, projects, project, views, calls, provider } = setup()
    const picked = join(root, 'picked.png')
    writeFileSync(picked, Buffer.from([42]))
    await views.generate({
      projectPath: project.path,
      name: '小明',
      variant: 'portrait',
      references: [picked],
      provider
    })
    const call = calls[0]
    expect(call?.prompt).toContain('面部特写')
    expect(call?.prompt).toContain('中性表情')
    expect(call?.references?.[0]).toBe(picked)
    expect(call?.references).toHaveLength(MAX_DEFAULT_CHARACTER_REFERENCES + 1)
    // 默认参考仍是该角色的人设图
    expect(call?.references?.slice(1).every((ref) => ref.includes('小明'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('rejects unknown characters', async () => {
    const { projects, project, views, provider } = setup()
    await expect(
      views.generate({ projectPath: project.path, name: '不存在', variant: 'turnaround', provider })
    ).rejects.toThrowError(/找不到角色/)
    projects.close({ path: project.path })
  })
})
