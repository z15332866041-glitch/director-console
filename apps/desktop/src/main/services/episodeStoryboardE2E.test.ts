import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createPromptService } from './promptService'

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

/** 每集场景不同：分镜段落的 scene 必须来自本集剧本，串集就会露馅。 */
const SCENES = ['便利店门口', '街道', '巷口']

const extractionLlm = {
  completeJson: async <T,>(req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => {
    // 只看 user 消息（系统提示里也有示例场景名，不能拿来判断本集场景）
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
 * 「真机」验收（第二阶段）：真实项目目录 + 真实 SQLite + 真实服务链接力。
 * 目录由 scripts/verify-episodes-phase2.mjs 通过 DC_EPISODE_E2E_DIR 指定，
 * 外部再用 node:sqlite 直接核对 episode / segment / shot / prompt_rev。
 */
describe('episode storyboard e2e (real project + real db file)', () => {
  it('confirms 3 episodes then generates per-episode storyboards with 1..N segment numbers', async () => {
    const base = process.env['DC_EPISODE_E2E_DIR'] ?? mkdtempSync(join(tmpdir(), 'dc-e2e2-'))
    rmSync(base, { recursive: true, force: true })
    mkdirSync(base, { recursive: true })

    const projects = createProjectService({ recentFile: join(base, 'recent.json') })
    const project = projects.create({ name: '一部剧多集', path: join(base, 'project') }).project
    const deps = { getDb: (p: string) => projects.getDb(p) }
    const script = createScriptService(deps)
    const board = createStoryboardService(deps)
    const prompts = createPromptService({ ...deps, templatesDir })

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

    const perEpisode: {
      id: string
      no: number
      title: string
      scene: string
      segments: { no: number; scene: string | null; shots: number }[]
      promptFiles: string[]
    }[] = []

    for (const episode of confirmed.episodes) {
      await script.extract({ projectPath: project.path, episodeId: episode.id, llm: extractionLlm })
      const generated = await board.generate({
        projectPath: project.path,
        episodeId: episode.id,
        llm: boardLlm,
        mode: 'all'
      })
      expect(generated.shots).toBe(3)
      const view = board.get({ projectPath: project.path, episodeId: episode.id })
      const rendered = prompts.render({ projectPath: project.path, episodeId: episode.id, styleId: 'minimax-h3' })
      expect(rendered.segments).toHaveLength(view.segments.length)

      perEpisode.push({
        id: episode.id,
        no: episode.no,
        title: episode.title,
        scene: SCENES[episode.no - 1]!,
        segments: view.segments.map((s) => ({
          no: s.no,
          scene: s.scene,
          shots: s.shots.length
        })),
        promptFiles: rendered.files
      })
    }

    // 每集段号从 1 开始
    for (const ep of perEpisode) {
      expect(ep.segments.length).toBeGreaterThan(0)
      expect(ep.segments.map((s) => s.no)).toEqual(ep.segments.map((_, i) => i + 1))
    }

    const db = projects.getDb(project.path)!
    const rows = db
      .prepare('SELECT episode_id, no, scene FROM segment ORDER BY episode_id, no')
      .all() as { episode_id: string; no: number; scene: string }[]
    // 跨集同号段共存：每条被 episode_id 区分
    expect(new Set(rows.map((r) => `${r.episode_id}:${r.no}`)).size).toBe(rows.length)
    expect(rows.length).toBe(perEpisode.reduce((sum, ep) => sum + ep.segments.length, 0))
    for (const ep of perEpisode) {
      for (const row of rows.filter((r) => r.episode_id === ep.id)) {
        expect(row.scene).toBe(ep.scene)
      }
    }

    writeFileSync(
      join(base, 'result.json'),
      JSON.stringify(
        {
          projectPath: project.path,
          dbPath: join(project.path, '.director', 'app.db'),
          episodes: perEpisode.map((ep) => ({
            id: ep.id,
            no: ep.no,
            title: ep.title,
            scene: ep.scene,
            segments: ep.segments,
            promptFiles: ep.promptFiles.length
          }))
        },
        null,
        2
      ),
      'utf-8'
    )
    projects.close({ path: project.path })
  })
})
