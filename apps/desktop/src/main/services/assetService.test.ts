import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createAssetService } from './assetService'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-asset-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const src = join(root, 'a.txt')
  writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
  const script = createScriptService({ getDb: (p) => projects.getDb(p) })
  await script.importScript({ projectPath: project.path, sourcePath: src })
  const exLlm = {
    completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
      ok: true,
      data: parse({
        docType: 'prose',
        characters: [{ name: '小明' }],
        scenes: [{ name: '客厅' }],
        dialogue: [],
        suggestions: []
      })
    })
  }
  await script.extract({ projectPath: project.path, llm: exLlm })
  const board = createStoryboardService({ getDb: (p) => projects.getDb(p) })
  const boardLlm = {
    completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
      ok: true,
      data: parse({ shots: [{ sceneIndex: 1, visual: '小明起身', durSec: 5 }], notes: [] })
    })
  }
  await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all' })
  const assets = createAssetService({ getDb: (p) => projects.getDb(p) })
  return { root, projects, project, assets }
}

describe('assetService', () => {
  it('upserts an asset with image and sha', async () => {
    const { root, projects, project, assets } = await setup()
    const img = join(root, 'xiao.png')
    writeFileSync(img, Buffer.from([1, 2, 3, 4]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
    expect(a.status).toBe('ready')
    expect(a.images[0]?.sha256).toHaveLength(64)
    expect(assets.list({ projectPath: project.path })).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('binds assets to a segment and clears gaps', async () => {
    const { root, projects, project, assets } = await setup()
    const img = join(root, 'xiao.png')
    writeFileSync(img, Buffer.from([9, 9, 9]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
    expect(assets.gap({ projectPath: project.path })[0]?.reason).toContain('未绑定')
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [a.id] })
    expect(assets.gap({ projectPath: project.path })).toEqual([])
    projects.close({ path: project.path })
  })

  it('builds an ordered reference manifest', async () => {
    const { root, projects, project, assets } = await setup()
    const img1 = join(root, 'a.png')
    const img2 = join(root, 'b.png')
    writeFileSync(img1, Buffer.from([1]))
    writeFileSync(img2, Buffer.from([2]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img1 })
    const b = assets.upsert({ projectPath: project.path, kind: 'scene', name: '客厅', filePath: img2 })
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [b.id, a.id] })
    const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
    expect(m.refs.map((r) => r.name)).toEqual(['客厅', '小明'])
    expect(m.refs.every((r) => r.exists)).toBe(true)
    expect(m.warnings).toEqual([])
    projects.close({ path: project.path })
  })

  it('flags missing asset images and gaps in consistency', async () => {
    const { root, projects, project, assets } = await setup()
    const img = join(root, 'a.png')
    writeFileSync(img, Buffer.from([1]))
    const a = assets.upsert({ projectPath: project.path, kind: 'character', name: '小明', filePath: img })
    assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [a.id] })
    const c = assets.consistency({ projectPath: project.path })
    expect(c.issues.some((i) => i.message.includes('客厅'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('rejects unknown asset binding', async () => {
    const { projects, project, assets } = await setup()
    expect(() => assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: ['nope'] })).toThrowError(/找不到资产/)
    projects.close({ path: project.path })
  })
})
