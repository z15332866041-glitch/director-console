import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'

const THREE_EPISODES = [
  '第1集 开端',
  '第1场 便利店门口 · 夜 · 外',
  '小明：走。',
  '第2集 对峙',
  '第1场 街道 · 夜 · 外',
  '老王：别走。',
  '第3集 结局',
  '第1场 巷口 · 夜 · 外',
  '（空镜）'
].join('\n')

/**
 * 「真机」验收：真实项目目录 + 真实 SQLite 文件 + 真实导入流程。
 * 固定目录由 scripts/verify-episodes.mjs 通过 DC_EPISODE_E2E_DIR 指定，
 * 便于外部用 node:sqlite 直接检查库里的 episode / script_doc。
 */
describe('episode import e2e (real project + real db file)', () => {
  it('imports a 3-episode text into 3 episodes and 3 script_docs', async () => {
    const base = process.env['DC_EPISODE_E2E_DIR'] ?? mkdtempSync(join(tmpdir(), 'dc-e2e-'))
    rmSync(base, { recursive: true, force: true })
    mkdirSync(base, { recursive: true })

    const projects = createProjectService({ recentFile: join(base, 'recent.json') })
    const project = projects.create({ name: '一部剧多集', path: join(base, 'project') }).project
    const script = createScriptService({ getDb: (p) => projects.getDb(p) })
    const src = join(base, '三集测试.txt')
    writeFileSync(src, THREE_EPISODES, 'utf-8')

    const preview = await script.importScript({ projectPath: project.path, sourcePath: src })
    expect(preview.needsConfirm).toBe(true)
    expect(preview.episodes.map((e) => e.no)).toEqual([1, 2, 3])

    const confirmed = await script.importScript({ projectPath: project.path, sourcePath: src, confirm: true })
    expect(confirmed.needsConfirm).toBe(false)

    const db = projects.getDb(project.path)!
    const episodes = db.prepare('SELECT id, no, title, status FROM episode ORDER BY no').all() as {
      id: string
      no: number
      title: string
      status: string
    }[]
    const docs = db.prepare('SELECT id, episode_id, structured FROM script_doc ORDER BY rowid').all() as {
      id: string
      episode_id: string
      structured: string | null
    }[]

    expect(episodes).toHaveLength(3)
    expect(docs).toHaveLength(3)
    expect(docs.every((d) => d.structured !== null)).toBe(true)
    expect(new Set(docs.map((d) => d.episode_id))).toEqual(new Set(episodes.map((e) => e.id)))

    writeFileSync(
      join(base, 'result.json'),
      JSON.stringify(
        {
          projectPath: project.path,
          dbPath: join(project.path, '.director', 'app.db'),
          episodes: episodes.map((e) => ({ no: e.no, title: e.title, status: e.status })),
          docs: docs.length
        },
        null,
        2
      ),
      'utf-8'
    )
    projects.close({ path: project.path })
  })
})
