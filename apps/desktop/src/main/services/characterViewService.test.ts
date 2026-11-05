import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createAssetService } from './assetService'
import { createCharacterService } from './characterService'
import { createCharacterViewService, MAX_DEFAULT_CHARACTER_REFERENCES } from './characterViewService'
import { createStorySettingService } from './storySetting'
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
  characters.upsert({
    projectPath: project.path,
    name: '小明',
    importance: 'lead',
    aliases: ['明明', '明哥'],
    appearance: '30 岁男性，瘦长脸，短寸头，黑色头发，身材高瘦，深灰夹克，眼神冷'
  })
  characters.upsert({
    projectPath: project.path,
    name: '路人甲',
    importance: 'npc',
    appearance: '50 岁男性，圆脸，秃顶，微胖，旧蓝制服'
  })
  characters.upsert({
    projectPath: project.path,
    name: '保安',
    importance: 'npc',
    appearance: '20 岁女性，鹅蛋脸，马尾，偏瘦，黑西装'
  })
  const assets = createAssetService({ getDb })
  const imageFiles: string[] = []
  for (let i = 0; i < 4; i++) {
    const f = join(root, `p-${i}.png`)
    writeFileSync(f, Buffer.from([i + 1]))
    imageFiles.push(f)
    assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: f })
  }
  const fake = fakeImages()
  const storySetting = createStorySettingService({ getDb })
  const views = createCharacterViewService({ getDb, images: fake.service })
  return { root, projects, project, assets, characters, storySetting, imageFiles, views, ...fake }
}

describe('characterViewService', () => {
  it('generates a single sheet prompt with the character appearance, 1024x1536 and 2:3 fallback', async () => {
    const { projects, project, views, calls, provider } = setup()
    const r = await views.generate({ projectPath: project.path, name: '小明', variant: 'sheet', provider })
    const call = calls[0]
    expect(call?.kind).toBe('character')
    expect(call?.name).toBe('小明')
    expect(call?.prompt).toContain('上半')
    expect(call?.prompt).toContain('下半')
    expect(call?.prompt).toContain('三视图')
    expect(call?.prompt).toContain('白底')
    expect(call?.prompt).toContain('不含任何文字')
    // 旧项目没有 setting 时用安全默认，并且提示词最前面就是故事设定
    expect(call?.prompt.startsWith('故事设定：当代 · 中国。')).toBe(true)
    expect(call?.prompt).toContain('中国人，东亚面孔')
    // 外形提示词优先于模板默认
    expect(call?.prompt).toContain('角色外形：30 岁男性，瘦长脸')
    expect(call?.prompt).toContain('明明')
    expect(call?.prompt).toContain('主角')
    expect(call?.size).toBe('1024x1536')
    expect(call?.ratio).toBe('2:3')
    // 默认只取该角色前 3 张已有图当参考
    expect(call?.references).toHaveLength(MAX_DEFAULT_CHARACTER_REFERENCES)
    expect(call?.references?.[0]).toContain('资产')
    expect(call?.references?.[0]).toContain('小明')
    expect(r.assetId).toBe('asset-1')
    projects.close({ path: project.path })
  })

  it('puts user-picked references first and still keeps the sheet template', async () => {
    const { root, projects, project, views, calls, provider } = setup()
    const picked = join(root, 'picked.png')
    writeFileSync(picked, Buffer.from([42]))
    await views.generate({
      projectPath: project.path,
      name: '小明',
      variant: 'sheet',
      references: [picked],
      provider
    })
    const call = calls[0]
    expect(call?.prompt).toContain('面部大特写')
    expect(call?.prompt).toContain('中性表情')
    expect(call?.references?.[0]).toBe(picked)
    expect(call?.references).toHaveLength(MAX_DEFAULT_CHARACTER_REFERENCES + 1)
    // 默认参考仍是该角色的人设图
    expect(call?.references?.slice(1).every((ref) => ref.includes('小明'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('gives each NPC its own appearance text so the generated prompts differ', async () => {
    const { projects, project, views, calls, provider } = setup()
    await views.generate({ projectPath: project.path, name: '路人甲', variant: 'sheet', provider })
    await views.generate({ projectPath: project.path, name: '保安', variant: 'sheet', provider })
    expect(calls[0]?.prompt).toContain('角色外形：50 岁男性，圆脸，秃顶')
    expect(calls[1]?.prompt).toContain('角色外形：20 岁女性，鹅蛋脸，马尾')
    expect(calls[0]?.prompt).not.toBe(calls[1]?.prompt)
    expect(calls[0]?.prompt).toContain('群众角色')
    projects.close({ path: project.path })
  })

  it('injects the project story setting at the front and updates immediately after editing', async () => {
    const { projects, project, storySetting, views, calls, provider } = setup()
    storySetting.set({
      projectPath: project.path,
      setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' }
    })
    await views.generate({ projectPath: project.path, name: '保安', variant: 'sheet', provider })
    const prompt = calls[0]?.prompt ?? ''
    expect(prompt.startsWith('故事设定：1990年代 · 中国 · 北方小城。')).toBe(true)
    expect(prompt).toContain('中国人，东亚面孔')
    expect(prompt).toContain('严格保持该族裔')
    // 保安 appearance 没写族裔，但提示词里必须有国家约束
    expect(prompt).toContain('角色外形：20 岁女性，鹅蛋脸，马尾，偏瘦，黑西装（族裔/国家：中国人，东亚面孔）')
    expect(storySetting.get({ projectPath: project.path }).era).toBe('1990年代')
    projects.close({ path: project.path })
  })

  it('rejects unknown characters', async () => {
    const { projects, project, views, provider } = setup()
    await expect(
      views.generate({ projectPath: project.path, name: '不存在', variant: 'sheet', provider })
    ).rejects.toThrowError(/找不到角色/)
    projects.close({ path: project.path })
  })
})
