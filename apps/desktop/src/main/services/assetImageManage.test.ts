import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { initRepo } from './workspaceService'
import { createAssetService } from './assetService'
import { createImageService } from './imageService'
import type { ImageGenProvider } from './imageService'

type Projects = ReturnType<typeof createProjectService>

/** 资产图片管理（删除 / 设为标准 / 上传 / 生成透传）用例：不需要分镜与剧本，起一个最小项目即可。 */
async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-asset-img-'))
  const dir = join(root, 'proj')
  mkdirSync(dir, { recursive: true })
  const raw = openDatabase(join(dir, DB_DIR, DB_FILE))
  raw
    .prepare('INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run('p-1', '剧', dir, '16:9', 24, new Date().toISOString())
  // 手动 cast 走 latestEntry，用一个空段把「标准图 → 参考图」这条链跑起来
  raw
    .prepare(
      `INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, scene, cast, status, current_version)
       VALUES ('seg-1', 'p-1', 1, 15, 362, 15.08, 0.5, 0.5, 14.08, NULL, '[]', 'pending', 0)`
    )
    .run()
  raw.close()
  initRepo(dir)
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.open({ path: dir })
  const assets = createAssetService({ getDb: (p) => projects.getDb(p) })
  const images = createImageService({ getDb: (p) => projects.getDb(p) })
  return { root, dir, projects, project, assets, images }
}

/** 直接写库 + 写项目内的图，避开 upsert 的 Git 提交，让用例保持毫秒级。 */
function seedAsset(
  projects: Projects,
  project: { path: string },
  kind: 'character' | 'scene' | 'prop',
  name: string,
  files: string[] = [name]
): { id: string; images: string[] } {
  const dir = join(project.path, '资产', kind)
  mkdirSync(dir, { recursive: true })
  const images = files.map((file, i) => {
    const rel = `资产/${kind}/${name}-${i}.png`
    writeFileSync(join(project.path, rel), Buffer.from(file))
    return { path: rel, sha256: '0'.repeat(64), bytes: Buffer.byteLength(file) }
  })
  const id = `asset-${kind}-${name}`
  const db = projects.getDb(project.path)
  if (!db) throw new Error('数据库未打开')
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, (SELECT id FROM project LIMIT 1), ?, ?, ?, ?, ?, ?)'
  ).run(id, kind, name, '[]', JSON.stringify(images), '{}', images.length ? 'ready' : 'missing')
  return { id, images: images.map((x) => x.path) }
}

function dbOf(projects: Projects, project: { path: string }) {
  const db = projects.getDb(project.path)
  if (!db) throw new Error('数据库未打开')
  return db
}

/** 标准图在参考图链路里的实际效果：手动 cast 走 latestEntry。 */
function castRefPath(assets: ReturnType<typeof createAssetService>, project: { path: string }, assetId: string): string {
  assets.bind({ projectPath: project.path, segmentNo: 1, assetIds: [assetId] })
  const m = assets.manifest({ projectPath: project.path, segmentNo: 1 })
  const ref = m.refs.find((item) => item.assetId === assetId)
  if (!ref) throw new Error('参考图里没有这个资产')
  return ref.path
}

interface ProviderCall {
  prompt: string
  references: string[]
  size?: string
  ratio?: string
}

function fakeProvider(calls: ProviderCall[]): ImageGenProvider {
  return {
    id: 'mock-images',
    async generate(req) {
      calls.push({
        prompt: req.prompt,
        references: req.references ?? [],
        ...(req.size ? { size: req.size } : {}),
        ...(req.ratio ? { ratio: req.ratio } : {})
      })
      return { ok: true as const, data: { bytes: Buffer.from(`image-${calls.length}`), mime: 'image/png' } }
    }
  }
}

describe('assetService 图片管理', () => {
  it('removeImage 移除标准图后 latestEntry 回退到最后一张，磁盘文件保留', async () => {
    const { projects, project, assets } = await setup()
    const seeded = seedAsset(projects, project, 'character', '小明', ['xiao-1', 'xiao-2', 'xiao-3'])
    const first = seeded.images[0]!
    const last = seeded.images[2]!

    // 先把第 1 张设为标准：参考图立刻变成第 1 张（证明 main 生效）
    assets.setMainImage({ projectPath: project.path, assetId: seeded.id, path: first })
    expect(castRefPath(assets, project, seeded.id)).toBe(first)

    const result = assets.removeImage({ projectPath: project.path, assetId: seeded.id, path: first })
    expect(result.images.map((img) => img.path)).toEqual([seeded.images[1], last])
    expect(result.status).toBe('ready')
    expect(result.message).toContain('文件仍保留')
    // 移除的是标准图：latestEntry 自动回退到最后一张
    expect(castRefPath(assets, project, seeded.id)).toBe(last)
    // 软移除：磁盘文件还在
    expect(existsSync(join(project.path, first))).toBe(true)
    projects.close({ path: project.path })
  })

  it('removeImage 移除最后一张后 status=missing', async () => {
    const { projects, project, assets } = await setup()
    const seeded = seedAsset(projects, project, 'prop', '牛皮纸袋', ['bag'])

    const result = assets.removeImage({ projectPath: project.path, assetId: seeded.id, path: seeded.images[0]! })
    expect(result.images).toEqual([])
    expect(result.status).toBe('missing')
    const listed = assets.list({ projectPath: project.path }).find((a) => a.id === seeded.id)
    expect(listed?.status).toBe('missing')
    expect(listed?.images).toHaveLength(0)
    projects.close({ path: project.path })
  })

  it('removeImage 拒绝不存在的图', async () => {
    const { projects, project, assets } = await setup()
    const seeded = seedAsset(projects, project, 'character', '小明', ['xiao-1'])
    expect(() =>
      assets.removeImage({ projectPath: project.path, assetId: seeded.id, path: '资产/character/没有这张.png' })
    ).toThrow(/没有这张图/)
    projects.close({ path: project.path })
  })

  it('setMainImage 唯一性：两张都设，只有最后设的那张是 main', async () => {
    const { projects, project, assets } = await setup()
    const seeded = seedAsset(projects, project, 'scene', '客厅', ['room-1', 'room-2'])
    const first = seeded.images[0]!
    const second = seeded.images[1]!

    assets.setMainImage({ projectPath: project.path, assetId: seeded.id, path: first })
    const result = assets.setMainImage({ projectPath: project.path, assetId: seeded.id, path: second })

    const mains = result.images.filter((img) => img.viewRole === 'main')
    expect(mains).toHaveLength(1)
    expect(mains[0]?.path).toBe(second)
    expect(result.images.find((img) => img.path === first)?.viewRole).toBeUndefined()
    expect(castRefPath(assets, project, seeded.id)).toBe(second)
    projects.close({ path: project.path })
  })

  it('setMainImage 保留场景四视图的机位标记（reverse/top/oblique 不算标准图）', async () => {
    const { projects, project, assets } = await setup()
    const seeded = seedAsset(projects, project, 'scene', '客厅', ['main', 'reverse'])
    dbOf(projects, project)
      .prepare('UPDATE asset SET images = ? WHERE id = ?')
      .run(
        JSON.stringify([
          { path: seeded.images[0], sha256: '0'.repeat(64), bytes: 3, viewRole: 'reverse' },
          { path: seeded.images[1], sha256: '0'.repeat(64), bytes: 3 }
        ]),
        seeded.id
      )

    const result = assets.setMainImage({ projectPath: project.path, assetId: seeded.id, path: seeded.images[1]! })
    expect(result.images.find((img) => img.path === seeded.images[0])?.viewRole).toBe('reverse')
    expect(result.images.filter((img) => img.viewRole === 'main')).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('uploadImage 复制到 资产/上传、登记 sha 并设为标准图', async () => {
    const { root, projects, project, assets } = await setup()
    const seeded = seedAsset(projects, project, 'character', '小明', ['xiao-1'])
    const source = join(root, '上传用.png')
    writeFileSync(source, Buffer.from('manual-upload-bytes'))

    const result = assets.uploadImage({ projectPath: project.path, assetId: seeded.id, sourcePath: source })

    expect(result.images).toHaveLength(2)
    expect(result.status).toBe('ready')
    const added = result.images[1]!
    expect(added.path.startsWith('资产/上传/character-小明-')).toBe(true)
    expect(added.path.endsWith('.png')).toBe(true)
    expect(added.sha256).toHaveLength(64)
    expect(added.bytes).toBe(Buffer.byteLength('manual-upload-bytes'))
    expect(added.viewRole).toBe('main')
    // 复制而不是移动：源文件保留，目标文件内容一致
    expect(existsSync(source)).toBe(true)
    const copied = join(project.path, added.path)
    expect(existsSync(copied)).toBe(true)
    expect(readFileSync(copied).toString()).toBe('manual-upload-bytes')
    // 上传即标准图
    expect(castRefPath(assets, project, seeded.id)).toBe(added.path)
    projects.close({ path: project.path })
  })

  it('uploadImage 拒绝非图片扩展名', async () => {
    const { root, projects, project, assets } = await setup()
    const seeded = seedAsset(projects, project, 'character', '小明', ['xiao-1'])
    const source = join(root, '说明.txt')
    writeFileSync(source, 'not an image')
    expect(() => assets.uploadImage({ projectPath: project.path, assetId: seeded.id, sourcePath: source })).toThrow(
      /png\/jpg\/jpeg\/webp/
    )
    projects.close({ path: project.path })
  })

  it('generate 透传 ratio / size 给生图供应商，并记到 features', async () => {
    const { projects, project, images } = await setup()
    const calls: ProviderCall[] = []
    const provider = fakeProvider(calls)

    const result = await images.generate({
      projectPath: project.path,
      prompt: '雨夜便利店门口，霓虹灯',
      kind: 'scene',
      name: '便利店门口',
      ratio: '4:3',
      size: '1K',
      provider
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]?.ratio).toBe('4:3')
    expect(calls[0]?.size).toBe('1K')
    const listed = createAssetService({ getDb: (p) => projects.getDb(p) }).list({ projectPath: project.path })
    const asset = listed.find((item) => item.id === result.assetId)
    expect(asset?.features['ratio']).toBe('4:3')
    expect(asset?.features['size']).toBe('1K')
    projects.close({ path: project.path })
  })

  it('generate 不传 ratio/size 时保持原默认（角色不带比例，场景走项目比例 + 2K）', async () => {
    const { projects, project, images } = await setup()
    const calls: ProviderCall[] = []
    const provider = fakeProvider(calls)

    await images.generate({ projectPath: project.path, prompt: '人物半身', kind: 'character', name: '小明', provider })
    await images.generate({ projectPath: project.path, prompt: '客厅全景', kind: 'scene', name: '客厅', provider })

    expect(calls[0]?.ratio).toBeUndefined()
    expect(calls[0]?.size).toBeUndefined()
    // 场景默认跟项目画幅 + 2K
    expect(calls[1]?.ratio).toBe('16:9')
    expect(calls[1]?.size).toBe('2K')
    projects.close({ path: project.path })
  })
})
