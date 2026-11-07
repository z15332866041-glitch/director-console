import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createAssetService } from './assetService'
import { createImageService, MAX_IMAGE_REFERENCES } from './imageService'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-img-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const src = join(root, 'a.txt')
  writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
  const script = createScriptService({ getDb: (p) => projects.getDb(p) })
  await script.importScript({ projectPath: project.path, sourcePath: src })
  await script.extract({
    projectPath: project.path,
    llm: {
      completeJson: async <T,>(_r: unknown, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({ docType: 'prose', characters: [{ name: '小明' }], scenes: [{ name: '客厅' }], dialogue: [], suggestions: [] })
      })
    }
  })
  const board = createStoryboardService({ getDb: (p) => projects.getDb(p) })
  await board.generate({
    projectPath: project.path,
    llm: {
      completeJson: async <T,>(_r: unknown, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({ shots: [{ sceneIndex: 1, visual: '小明起身', durSec: 5 }], notes: [] })
      })
    },
    mode: 'all'
  })
  const assets = createAssetService({ getDb: (p) => projects.getDb(p) })
  const img = join(root, 'x.png')
  writeFileSync(img, Buffer.from([1, 2, 3]))
  const characterAsset = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
  assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [characterAsset.id] })
  return {
    root,
    projects,
    project,
    assets,
    characterAsset,
    images: createImageService({ getDb: (p) => projects.getDb(p) })
  }
}

describe('imageService', () => {
  it('generates an image with cast references in order', async () => {
    const { projects, project, images } = await setup()
    let refs: string[] = []
    const provider = {
      id: 'fake',
      generate: async (req: { prompt: string; references?: string[] }) => {
        refs = req.references ?? []
        return { ok: true as const, data: { bytes: Buffer.from([9, 8, 7]), mime: 'image/png' } }
      }
    }
    const r = await images.generate({ projectPath: project.path, prompt: '小明站着', segmentNo: 1, provider })
    expect(r.references).toBe(1)
    expect(r.referencesUsed).toEqual(refs)
    expect(refs[0]).toContain('资产')
    expect(existsSync(join(project.path, r.path))).toBe(true)
    projects.close({ path: project.path })
  })

  it('propagates provider errors', async () => {
    const { projects, project, images } = await setup()
    const provider = {
      id: 'fake',
      generate: async () => ({ ok: false as const, error: new Error('boom') })
    }
    await expect(images.generate({ projectPath: project.path, prompt: 'x', provider })).rejects.toThrowError(/boom/)
    projects.close({ path: project.path })
  })

  it('merges explicit references with cast references and dedupes them', async () => {
    const { root, projects, project, characterAsset, images } = await setup()
    const extra: string[] = []
    for (let i = 0; i < 3; i++) {
      const f = join(root, `ref-${i}.png`)
      writeFileSync(f, Buffer.from([i]))
      extra.push(f)
    }
    const castImageRel = characterAsset.images[0]?.path ?? ''
    const castAbs = join(project.path, castImageRel)
    let refs: string[] = []
    const provider = {
      id: 'fake',
      generate: async (req: { prompt: string; references?: string[] }) => {
        refs = req.references ?? []
        return { ok: true as const, data: { bytes: Buffer.from([5, 5, 5]), mime: 'image/png' } }
      }
    }
    // 显式参考图里重复给同一张（相对路径），cast 还会再派生一次同一张
    const r = await images.generate({
      projectPath: project.path,
      prompt: '带参考图',
      segmentNo: 1,
      references: [castImageRel, castImageRel, extra[0] ?? ''],
      provider
    })
    // 显式在前、cast 补后，同一张只保留一次
    expect(refs).toEqual([castAbs, extra[0]])
    expect(refs.filter((p) => p === castAbs)).toHaveLength(1)
    expect(refs).toHaveLength(2)
    expect(r.referencesUsed).toEqual(refs)
    expect(r.references).toBe(2)
    projects.close({ path: project.path })
  })

  it('caps merged references at 9', async () => {
    const { root, projects, project, images } = await setup()
    const extra: string[] = []
    for (let i = 0; i < 12; i++) {
      const f = join(root, `many-${i}.png`)
      writeFileSync(f, Buffer.from([i]))
      extra.push(f)
    }
    let refs: string[] = []
    const provider = {
      id: 'fake',
      generate: async (req: { prompt: string; references?: string[] }) => {
        refs = req.references ?? []
        return { ok: true as const, data: { bytes: Buffer.from([6, 6, 6]), mime: 'image/png' } }
      }
    }
    const r = await images.generate({ projectPath: project.path, prompt: '上限', references: extra, provider })
    expect(refs).toHaveLength(MAX_IMAGE_REFERENCES)
    expect(new Set(refs)).toHaveLength(MAX_IMAGE_REFERENCES)
    expect(r.references).toBe(MAX_IMAGE_REFERENCES)
    projects.close({ path: project.path })
  })

  it('appends to the matching character asset instead of creating a new one', async () => {
    const { projects, project, assets, characterAsset, images } = await setup()
    const provider = {
      id: 'fake',
      generate: async () => ({ ok: true as const, data: { bytes: Buffer.from([7, 7, 7]), mime: 'image/png' } })
    }
    const r = await images.generate({
      projectPath: project.path,
      prompt: '同一角色三视图',
      kind: 'character',
      name: '小明',
      provider
    })
    const characters = assets.list({ projectPath: project.path }).filter((a) => a.kind === 'character' && a.name === '小明')
    expect(characters).toHaveLength(1)
    expect(characters[0]?.id).toBe(characterAsset.id)
    expect(r.assetId).toBe(characterAsset.id)
    expect(characters[0]?.images).toHaveLength(2)
    projects.close({ path: project.path })
  })

  it('creates a new scene asset for kind=scene', async () => {
    const { projects, project, assets, images } = await setup()
    const provider = {
      id: 'fake',
      generate: async () => ({ ok: true as const, data: { bytes: Buffer.from([4, 4, 4]), mime: 'image/png' } })
    }
    const r = await images.generate({
      projectPath: project.path,
      prompt: '夜晚的客厅',
      kind: 'scene',
      name: '客厅-夜',
      provider
    })
    // 抽取阶段现在会给没有 prompt 的场景补占位提示词，因此资产表里已有「客厅」；
    // 这里只关心本次新生成的「客厅-夜」不会覆盖/复用到别的场景资产。
    const scenes = assets
      .list({ projectPath: project.path })
      .filter((a) => a.kind === 'scene' && a.name === '客厅-夜')
    expect(scenes).toHaveLength(1)
    expect(scenes[0]?.id).toBe(r.assetId)
    expect(scenes[0]?.images).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('passes the requested size and ratio through to the provider', async () => {
    const { projects, project, images } = await setup()
    let seen: { size?: string; ratio?: string } = {}
    const provider = {
      id: 'fake',
      generate: async (req: { prompt: string; references?: string[]; size?: string; ratio?: string }) => {
        seen = { size: req.size, ratio: req.ratio }
        return { ok: true as const, data: { bytes: Buffer.from([3, 3, 3]), mime: 'image/png' } }
      }
    }
    await images.generate({
      projectPath: project.path,
      prompt: '竖版角色设定图',
      size: '1024x1536',
      ratio: '2:3',
      provider
    })
    expect(seen).toEqual({ size: '1024x1536', ratio: '2:3' })
    projects.close({ path: project.path })
  })

  it('rejects explicit references that do not exist', async () => {
    const { projects, project, images } = await setup()
    const provider = {
      id: 'fake',
      generate: async () => ({ ok: true as const, data: { bytes: Buffer.from([1]), mime: 'image/png' } })
    }
    await expect(
      images.generate({ projectPath: project.path, prompt: 'x', references: ['资产/没有这张.png'], provider })
    ).rejects.toThrowError(/参考图不存在/)
    projects.close({ path: project.path })
  })
})
