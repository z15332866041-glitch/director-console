import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createAssetService } from './assetService'
import { createImageService } from './imageService'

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
  const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
  assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [a.id] })
  return { projects, project, images: createImageService({ getDb: (p) => projects.getDb(p) }) }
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
})
