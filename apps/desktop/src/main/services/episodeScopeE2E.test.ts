import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createPromptService } from './promptService'
import { createAssetService } from './assetService'
import { createGenerationService } from './generationService'
import { createBatchService } from './batchService'
import { createPreflightService } from './preflightService'
import { createReportService } from './reportService'

const templatesDir = join(process.cwd(), '..', '..', 'templates', 'styles')

const THREE_EPISODES = [
  '第1集 开端',
  '第1场 便利店门口 · 夜 · 外',
  '小明：走。',
  '第2集 对峙',
  '第1场 街道 · 夜 · 外',
  '老王：别走。',
  '第3集 结局',
  '第1场 巷口 · 夜 · 外',
  '小明：结束了。'
].join('\n')

const SCENES = ['便利店门口', '街道', '巷口']

const extractionLlm = {
  completeJson: async <T,>(req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => {
    const messages = (req as { messages?: { content?: string }[] }).messages ?? []
    const text = messages.map((m) => m.content ?? '').join('\n')
    const scene = SCENES.find((name) => text.includes(name)) ?? SCENES[0]!
    return {
      ok: true,
      data: parse({
        docType: 'prose',
        characters: [{ name: '小明' }, { name: '老王' }],
        scenes: [{ name: scene }],
        dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '小明', text: '走。' }],
        suggestions: []
      })
    }
  }
}

const boardLlm = {
  completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
    ok: true,
    data: parse({
      shots: [
        { sceneIndex: 1, visual: '镜头1', durSec: 5 },
        { sceneIndex: 1, visual: '镜头2', durSec: 4 },
        { sceneIndex: 1, visual: '镜头3', durSec: 6 }
      ],
      notes: []
    })
  })
}

/**
 * 「真机」验收（分集第三阶段，不调付费接口）：
 * 真实项目目录 + 真实 SQLite + 真实服务链，验证批量/预检/运行队列/报告都按集切分。
 */
describe('episode-scoped batch / preflight / queue / report (real project + real db)', () => {
  it('only touches the current episode for batch, preflight, runQueue and report', async () => {
    const base = mkdtempSync(join(tmpdir(), 'dc-e2e-ep-scope-'))
    try {
      const projects = createProjectService({ recentFile: join(base, 'recent.json') })
      const project = projects.create({ name: '一部剧多集-批次', path: join(base, 'project') }).project

      // 真实项目至少有 1 条工作流档案；没有档案 enqueue 会被前置校验拦下（另有专门用例覆盖）
      const db0 = projects.getDb(project.path)!
      db0.prepare(
        "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping) VALUES ('wf-test', 'h3-9img', 'runninghub', '2117137894283505665', 'derive', '[]')"
      ).run()
      const deps = { getDb: (p: string) => projects.getDb(p) }
      const script = createScriptService(deps)
      const board = createStoryboardService(deps)
      const prompts = createPromptService({ ...deps, templatesDir })
      const assets = createAssetService(deps)

      const src = join(base, '三集测试.txt')
      writeFileSync(src, THREE_EPISODES, 'utf-8')

      const preview = await script.importScript({ projectPath: project.path, sourcePath: src })
      expect(preview.needsConfirm).toBe(true)
      const confirmed = script.importEpisodesConfirm({
        projectPath: project.path,
        episodes: preview.episodes.map((e) => ({ no: e.no, title: e.title, text: e.text })),
        sourcePath: src,
        encoding: preview.encoding
      })
      expect(confirmed.episodes.map((e) => e.no)).toEqual([1, 2, 3])
      const [ep1, ep2, ep3] = confirmed.episodes
      expect(ep1 && ep2 && ep3).toBeTruthy()

      // 第 1、2 集各有分镜与提示词；第 3 集故意留空，用来证明批量/预检不会扫别集
      for (const episode of [ep1!, ep2!]) {
        await script.extract({ projectPath: project.path, episodeId: episode.id, llm: extractionLlm })
        await board.generate({ projectPath: project.path, episodeId: episode.id, llm: boardLlm, mode: 'all' })
        prompts.render({ projectPath: project.path, episodeId: episode.id, styleId: 'minimax-h3' })
      }

      const db = projects.getDb(project.path)!
      const segsOf = (episodeId: string): { id: string; no: number; scene: string | null }[] =>
        db
          .prepare('SELECT id, no, scene FROM segment WHERE episode_id = ? ORDER BY no')
          .all(episodeId) as { id: string; no: number; scene: string | null }[]
      const ep1Segs = segsOf(ep1!.id)
      const ep2Segs = segsOf(ep2!.id)
      expect(ep1Segs.length).toBeGreaterThan(0)
      expect(ep2Segs.length).toBeGreaterThan(0)
      // 两集段号都从 1 开始且互不覆盖
      expect(ep1Segs.map((s) => s.no)).toEqual(ep1Segs.map((_, i) => i + 1))
      expect(ep2Segs.map((s) => s.no)).toEqual(ep2Segs.map((_, i) => i + 1))
      expect(segsOf(ep3!.id)).toHaveLength(0)

      // 场景图：批量生成有场景门禁，按每集自己的场景建
      mkdirSync(join(project.path, '素材'), { recursive: true })
      for (const scene of [SCENES[0]!, SCENES[1]!]) {
        const img = join(base, `scene-${scene}.png`)
        writeFileSync(img, Buffer.from(`scene-${scene}`))
        assets.upsert({ projectPath: project.path, kind: 'scene', name: scene, filePath: img })
      }

      const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
      const batch = createBatchService({ getDb: (p) => projects.getDb(p), generation: gen })

      // 第 2 集批量：只入队第 2 集的段，段号从 1 起，与第 1 集同号段互不干扰
      const b2 = batch.create({ projectPath: project.path, episodeId: ep2!.id, segmentFrom: 1, segmentTo: 99 })
      expect(b2.episodeId).toBe(ep2!.id)
      expect(b2.taskIds).toHaveLength(ep2Segs.length)
      expect(gen.list({ projectPath: project.path, episodeId: ep2!.id })).toHaveLength(ep2Segs.length)
      expect(gen.list({ projectPath: project.path, episodeId: ep1!.id })).toHaveLength(0)
      const ep2Gen = db.prepare('SELECT DISTINCT episode_id FROM generation').all() as { episode_id: string }[]
      expect(ep2Gen).toEqual([{ episode_id: ep2!.id }])

      // 第 3 集没有分镜：批量必须报「没有分段」，而不是拿别集的段凑数
      expect(() =>
        batch.create({ projectPath: project.path, episodeId: ep3!.id, segmentFrom: 1, segmentTo: 99 })
      ).toThrowError(/没有分段/)

      const pre = createPreflightService({ getDb: (p) => projects.getDb(p) })
      expect(pre.check({ projectPath: project.path, episodeId: ep3!.id }).issues.some((i) => i.code === 'NO_SEGMENT')).toBe(
        true
      )
      const p2 = pre.check({ projectPath: project.path, episodeId: ep2!.id })
      expect(p2.issues.some((i) => i.code === 'NO_SEGMENT')).toBe(false)
      expect(p2.errors).toBe(0)

      // 第 1 集也建批次，然后只跑第 1 集的队列：第 2 集任务必须继续排队
      const b1 = batch.create({ projectPath: project.path, episodeId: ep1!.id, segmentFrom: 1, segmentTo: 99 })
      expect(b1.taskIds).toHaveLength(ep1Segs.length)
      const run = await gen.runQueue({
        projectPath: project.path,
        episodeId: ep1!.id,
        executor: async () => ({ ok: true, file: '生成/段01/段01-V1.mp4' })
      })
      expect(run.processed).toBe(ep1Segs.length)
      expect(run.failed).toBe(0)
      expect(gen.list({ projectPath: project.path, episodeId: ep1!.id }).every((t) => t.state === 'done')).toBe(true)
      expect(gen.list({ projectPath: project.path, episodeId: ep2!.id }).every((t) => t.state === 'queued')).toBe(true)

      // 报告按集导出：第 1 集单独一份，项目报告仍然是全项目一份
      const report = createReportService({ getDb: (p) => projects.getDb(p) })
      const r1 = report.generate({ projectPath: project.path, episodeId: ep1!.id })
      expect(r1.mdFile).toContain('第01集-生产报告.md')
      expect(r1.counts.segments).toBe(ep1Segs.length)
      const got = report.get({ projectPath: project.path, episodeId: ep1!.id })
      expect(got.md).toContain('第 1 集')
      const projectReport = report.generate({ projectPath: project.path })
      expect(projectReport.mdFile).toContain('生产报告.md')
      expect(projectReport.mdFile).not.toContain('第01集')
      expect(projectReport.counts.segments).toBe(ep1Segs.length + ep2Segs.length)
      projects.close({ path: project.path })
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
