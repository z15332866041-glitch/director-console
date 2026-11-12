import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appError } from '@dc/contracts'
import type { ShotBoardView } from '@dc/contracts'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createAssetService } from './assetService'
import { createImageService } from './imageService'
import type { ImageGenerateInput, ImageGenerateResult } from './imageService'
import { createStoryboardFrameService } from './storyboardFrameService'
import { createGenerationService } from './generationService'
import type { LlmLike } from './scriptService'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-shot-board-'))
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
        data: parse({
          docType: 'prose',
          characters: [{ name: '小明' }],
          scenes: [{ name: '客厅' }],
          dialogue: [],
          suggestions: []
        })
      })
    }
  })
  const board = createStoryboardService({ getDb: (p) => projects.getDb(p) })
  await board.generate({
    projectPath: project.path,
    llm: {
      completeJson: async <T,>(_r: unknown, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({
          shots: [
            { sceneIndex: 1, visual: '小明起身', durSec: 5 },
            { sceneIndex: 1, visual: '小明开门', durSec: 4 }
          ],
          notes: []
        })
      })
    },
    mode: 'all'
  })
  const db = projects.getDb(project.path)!
  const shots = db
    .prepare('SELECT id, no FROM shot ORDER BY no')
    .all() as { id: string; no: number }[]
  const assets = createAssetService({ getDb: (p) => projects.getDb(p) })
  const sceneFile = join(root, 'scene.png')
  const propFile = join(root, 'prop.png')
  writeFileSync(sceneFile, Buffer.from('scene'))
  writeFileSync(propFile, Buffer.from('prop'))
  const scene = assets.upsert({ projectPath: project.path, kind: 'scene', name: '客厅', filePath: sceneFile })
  const prop = assets.upsert({ projectPath: project.path, kind: 'prop', name: '搪瓷缸', filePath: propFile })

  const imageCalls: ImageGenerateInput[] = []
  const images = {
    generate: async (input: ImageGenerateInput): Promise<ImageGenerateResult> => {
      imageCalls.push(input)
      return {
        assetId: 'img',
        path: `资产/分镜/candidate-${imageCalls.length}.png`,
        sha256: '0'.repeat(64),
        references: input.references?.length ?? 0,
        referencesUsed: input.references ?? []
      }
    }
  }
  const provider = {
    id: 'fake',
    generate: async () => ({ ok: true as const, data: { bytes: Buffer.from([1]), mime: 'image/png' } })
  }
  const svc = createStoryboardFrameService({
    getDb: (p) => projects.getDb(p),
    images,
    getProvider: () => provider
  })
  const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
  const imageService = createImageService({ getDb: (p) => projects.getDb(p) })
  return {
    root,
    projects,
    project,
    db,
    shots,
    scene,
    prop,
    imageCalls,
    svc,
    gen,
    imageService,
    close: () => projects.close({ path: project.path })
  }
}

function view(value: ShotBoardView): ShotBoardView {
  return value
}

describe('storyboardFrameService', () => {
  it('默认关闭：不存在记录时返回空态', async () => {
    const env = await setup()
    const v = env.svc.get({ projectPath: env.project.path, shotId: env.shots[0]!.id })
    expect(view(v).enabled).toBe(false)
    expect(v.prompt).toBeNull()
    expect(v.refAssetIds).toEqual([])
    expect(v.candidates).toEqual([])
    expect(v.pickedPath).toBeNull()
    env.close()
  })

  it('开关持久化：setEnabled 后新服务实例仍读到', async () => {
    const env = await setup()
    const shotId = env.shots[0]!.id
    env.svc.setEnabled({ projectPath: env.project.path, shotId, enabled: true })
    const fresh = createStoryboardFrameService({
      getDb: (p) => env.projects.getDb(p),
      images: { generate: async () => ({}) } as never,
      getProvider: () => ({ id: 'x', generate: async () => ({ ok: false, error: new Error('no') }) })
    })
    expect(fresh.get({ projectPath: env.project.path, shotId }).enabled).toBe(true)
    env.svc.setEnabled({ projectPath: env.project.path, shotId, enabled: false })
    expect(env.svc.get({ projectPath: env.project.path, shotId }).enabled).toBe(false)
    env.close()
  })

  it('保存提示词与参考资产 id，并去重/校验', async () => {
    const env = await setup()
    const shotId = env.shots[0]!.id
    env.svc.savePrompt({ projectPath: env.project.path, shotId, prompt: '  午后客厅，小明回头  ' })
    const refs = env.svc.setRefs({
      projectPath: env.project.path,
      shotId,
      assetIds: [env.scene.id, env.prop.id, env.scene.id]
    })
    expect(refs.prompt).toBe('午后客厅，小明回头')
    expect(refs.refAssetIds).toEqual([env.scene.id, env.prop.id])
    expect(() =>
      env.svc.setRefs({ projectPath: env.project.path, shotId, assetIds: ['missing-asset'] })
    ).toThrowError(/参考资产不存在/)
    env.close()
  })

  it('AI 写提示词：返回建议文本不落库；坏 JSON 报中文错', async () => {
    const env = await setup()
    const shotId = env.shots[0]!.id
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({ prompt: '午后客厅，小明从木沙发起身，中景，暖黄色调' })
      })
    } as unknown as LlmLike
    const drafted = await env.svc.draftPrompt({
      projectPath: env.project.path,
      shotId,
      idea: '下午，有点逆光',
      llm
    })
    expect(drafted.prompt).toContain('小明')
    expect(env.svc.get({ projectPath: env.project.path, shotId }).prompt).toBeNull()

    const bad = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T) => {
        try {
          return { ok: true as const, data: parse({ nope: true }) }
        } catch (e) {
          return {
            ok: false as const,
            error: appError('run', 'PROVIDER_ERROR', `LLM 返回的 JSON 不合法：${String(e)}`)
          }
        }
      }
    } as unknown as LlmLike
    await expect(
      env.svc.draftPrompt({ projectPath: env.project.path, shotId, idea: '', llm: bad })
    ).rejects.toThrowError(/JSON 不合法/)
    env.close()
  })

  it('generate 调生图写入 candidates（项目比例 + 参考图）', async () => {
    const env = await setup()
    const shotId = env.shots[0]!.id
    env.svc.savePrompt({ projectPath: env.project.path, shotId, prompt: '午后客厅' })
    env.svc.setRefs({ projectPath: env.project.path, shotId, assetIds: [env.prop.id] })
    const v = await env.svc.generate({ projectPath: env.project.path, shotId, count: 2 })
    expect(v.candidates).toHaveLength(2)
    expect(v.candidates[0]?.path).toBe('资产/分镜/candidate-1.png')
    expect(env.imageCalls).toHaveLength(2)
    expect(env.imageCalls[0]?.ratio).toBe('16:9')
    expect(env.imageCalls[0]?.prompt).toBe('午后客厅')
    expect(env.imageCalls[0]?.references?.[0]).toContain('资产/prop/')
    expect(env.imageCalls[0]?.subdir).toBe('分镜')
    await expect(env.svc.generate({ projectPath: env.project.path, shotId, count: 6 })).rejects.toThrowError(
      /1–5/
    )
    env.close()
  })

  it('pick 生效；apply 要求先 pick', async () => {
    const env = await setup()
    const shotId = env.shots[0]!.id
    env.svc.savePrompt({ projectPath: env.project.path, shotId, prompt: '午后客厅' })
    const generated = await env.svc.generate({ projectPath: env.project.path, shotId, count: 1 })
    expect(() => env.svc.apply({ projectPath: env.project.path, shotId })).toThrowError(/先生成候选图|确认分镜图|选中一张/)
    expect(() =>
      env.svc.pick({ projectPath: env.project.path, shotId, path: '资产/分镜/not-there.png' })
    ).toThrowError(/找不到这张候选图/)
    const picked = env.svc.pick({
      projectPath: env.project.path,
      shotId,
      path: generated.candidates[0]!.path
    })
    expect(picked.pickedPath).toBe(generated.candidates[0]!.path)
    const applied = env.svc.apply({ projectPath: env.project.path, shotId })
    expect(applied.enabled).toBe(true)
    expect(applied.pickedPath).toBe(generated.candidates[0]!.path)
    env.close()
  })

  it('listEnabled 只列已启用分镜图的镜头', async () => {
    const env = await setup()
    const shotId = env.shots[0]!.id
    env.svc.savePrompt({ projectPath: env.project.path, shotId, prompt: '午后客厅' })
    const generated = await env.svc.generate({ projectPath: env.project.path, shotId, count: 1 })
    env.svc.pick({ projectPath: env.project.path, shotId, path: generated.candidates[0]!.path })
    env.svc.apply({ projectPath: env.project.path, shotId })
    const list = env.svc.listEnabled({ projectPath: env.project.path })
    expect(list).toHaveLength(1)
    expect(list[0]?.shotId).toBe(shotId)
    expect(list[0]?.generated).toBe(false)
    env.close()
  })

  it('未 pick 时 startShot 报中文错', async () => {
    const env = await setup()
    const shotId = env.shots[0]!.id
    env.svc.setEnabled({ projectPath: env.project.path, shotId, enabled: true })
    expect(() => env.gen.startShot({ projectPath: env.project.path, shotId })).toThrowError(
      /还没有确认分镜图/
    )
    env.close()
  })
})
