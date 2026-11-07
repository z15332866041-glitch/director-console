import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appError } from '@dc/contracts'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createEpisodeService } from './episodeService'

const THREE_EPISODES = [
  '第1集 开端',
  '第1场 便利店门口',
  '小明：走。',
  '第2集 对峙',
  '第1场 街道',
  '老王：别走。',
  '第3集 结局',
  '第1场 巷口',
  '（空镜）'
].join('\n')

function setup(): {
  root: string
  projects: ReturnType<typeof createProjectService>
  projectPath: string
  script: ReturnType<typeof createScriptService>
  episodes: ReturnType<typeof createEpisodeService>
} {
  const root = mkdtempSync(join(tmpdir(), 'dc-split-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const script = createScriptService({ getDb: (p) => projects.getDb(p) })
  const episodes = createEpisodeService({ getDb: (p) => projects.getDb(p) })
  return { root, projects, projectPath: project.path, script, episodes }
}

function writeSource(root: string, text: string): string {
  const src = join(root, '三集.txt')
  writeFileSync(src, text, 'utf-8')
  return src
}

describe('script import split (stage 1)', () => {
  it('returns a split preview without writing anything before confirm', async () => {
    const { root, projects, projectPath, script } = setup()
    const src = writeSource(root, THREE_EPISODES)
    const result = await script.importScript({ projectPath, sourcePath: src })

    expect(result.needsConfirm).toBe(true)
    expect(result.episodes.map((e) => e.no)).toEqual([1, 2, 3])
    expect(result.episodes.map((e) => e.title)).toEqual(['第1集 开端', '第2集 对峙', '第3集 结局'])
    expect(result.episodes.every((e) => e.chars > 0)).toBe(true)
    expect(result.preview).toContain('第2集 对峙')
    // 旧前端仍拿到整段 structured，不会因为缺字段崩溃
    expect(result.structured.raw).toContain('第3集 结局')

    const db = projects.getDb(projectPath)!
    const episodeCount = db.prepare('SELECT COUNT(*) AS c FROM episode').get() as { c: number }
    expect(episodeCount.c).toBe(1)
    const docCount = db.prepare('SELECT COUNT(*) AS c FROM script_doc').get() as { c: number }
    expect(docCount.c).toBe(1)
    const onlyDoc = db.prepare('SELECT structured FROM script_doc').get() as { structured: string | null }
    expect(onlyDoc.structured).toBeNull()
    projects.close({ path: projectPath })
  })

  it('writes one episode + one script_doc per section after confirm', async () => {
    const { root, projects, projectPath, script } = setup()
    const src = writeSource(root, THREE_EPISODES)
    const result = await script.importScript({ projectPath, sourcePath: src, confirm: true })

    expect(result.needsConfirm).toBe(false)
    const db = projects.getDb(projectPath)!
    const episodes = db.prepare('SELECT id, no, title, status, source_path FROM episode ORDER BY no').all() as {
      id: string
      no: number
      title: string
      status: string
      source_path: string | null
    }[]
    expect(episodes.map((e) => e.no)).toEqual([1, 2, 3])
    expect(episodes.map((e) => e.title)).toEqual(['第1集 开端', '第2集 对峙', '第3集 结局'])
    expect(episodes.every((e) => e.status === 'scripted')).toBe(true)
    expect(episodes.every((e) => e.source_path === src)).toBe(true)

    const docs = db.prepare('SELECT id, episode_id, structured FROM script_doc ORDER BY rowid').all() as {
      id: string
      episode_id: string
      structured: string | null
    }[]
    expect(docs).toHaveLength(3)
    expect(docs.every((d) => d.structured !== null)).toBe(true)
    expect(new Set(docs.map((d) => d.episode_id))).toEqual(new Set(episodes.map((e) => e.id)))

    const secondDoc = docs.find((d) => d.episode_id === episodes[1]!.id)!
    const second = JSON.parse(secondDoc.structured!) as { raw: string }
    expect(second.raw).toContain('第2集 对峙')
    expect(second.raw).toContain('老王：别走。')
    // 集标题行保留在正文里；各集内容不丢
    const third = JSON.parse(docs.find((d) => d.episode_id === episodes[2]!.id)!.structured!) as { raw: string }
    expect(third.raw.trim().startsWith('第3集 结局')).toBe(true)

    expect(existsSync(join(projectPath, '剧本', '集', '第02集.md'))).toBe(true)
    expect(readFileSync(join(projectPath, '剧本', '集', '第02集.md'), 'utf-8')).toContain('老王：别走。')
    projects.close({ path: projectPath })
  })

  it('keeps old calls working on the default episode (第 1 集)', async () => {
    const { root, projects, projectPath, script, episodes } = setup()
    const src = writeSource(root, THREE_EPISODES)
    await script.importScript({ projectPath, sourcePath: src, confirm: true })

    const defaultDoc = script.get({ projectPath })
    expect(String((defaultDoc?.structured as { raw: string } | null)?.raw)).toContain('第1集 开端')
    expect(String((defaultDoc?.structured as { raw: string } | null)?.raw)).not.toContain('第2集 对峙')

    const ep3 = episodes.list({ projectPath }).find((e) => e.no === 3)!
    const thirdDoc = script.get({ projectPath, episodeId: ep3.id })
    expect(String((thirdDoc?.structured as { raw: string } | null)?.raw)).toContain('第3集 结局')
    expect(() => episodes.resolve({ projectPath, episodeId: 'nope' })).toThrowError(/找不到该集/)
    projects.close({ path: projectPath })
  })

  it('keeps the legacy single-episode import when there is no marker', async () => {
    const { root, projects, projectPath, script } = setup()
    const src = join(root, '单集.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
    const result = await script.importScript({ projectPath, sourcePath: src })

    expect(result.needsConfirm).toBe(false)
    expect(result.episodes).toHaveLength(1)
    expect(result.episodes[0]?.no).toBe(1)
    expect(result.structured.scenes).toHaveLength(1)

    const db = projects.getDb(projectPath)!
    const episodeCount = db.prepare('SELECT COUNT(*) AS c FROM episode').get() as { c: number }
    expect(episodeCount.c).toBe(1)
    const doc = db.prepare('SELECT structured FROM script_doc').get() as { structured: string | null }
    expect(doc.structured).not.toBeNull()
    const ep = db.prepare('SELECT status FROM episode').get() as { status: string }
    expect(ep.status).toBe('scripted')
    projects.close({ path: projectPath })
  })

  it('does not create empty episodes on confirm', async () => {
    const { root, projects, projectPath, script } = setup()
    const src = join(root, '有空集.txt')
    writeFileSync(
      src,
      ['第1集 开端', '第1场 客厅', '小明：走。', '第2集 空集', '', '第3集 结局', '第1场 巷口', '（空镜）'].join('\n'),
      'utf-8'
    )
    await script.importScript({ projectPath, sourcePath: src, confirm: true })
    const db = projects.getDb(projectPath)!
    const rows = db.prepare('SELECT no, title FROM episode ORDER BY no').all() as { no: number; title: string }[]
    expect(rows.map((r) => r.no)).toEqual([1, 3])
    expect(rows.map((r) => r.title)).toEqual(['第1集 开端', '第3集 结局'])
    const docs = db.prepare('SELECT COUNT(*) AS c FROM script_doc WHERE structured IS NOT NULL').get() as { c: number }
    expect(docs.c).toBe(2)
    projects.close({ path: projectPath })
  })

  it('imports into an explicit episode and reports a friendly error for its empty script', async () => {
    const { root, projects, projectPath, script, episodes } = setup()
    const ep2 = episodes.create({ projectPath, title: '第2集 手写' })
    const src = join(root, '单集.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
    await script.importScript({ projectPath, sourcePath: src, episodeId: ep2.id })

    expect(script.get({ projectPath })).toBeNull()
    expect(String((script.get({ projectPath, episodeId: ep2.id })?.structured as { raw: string }).raw)).toContain('小明')
    await expect(
      script.extract({
        projectPath,
        episodeId: episodes.list({ projectPath }).find((e) => e.no === 1)!.id,
        llm: { completeJson: async () => ({ ok: false as const, error: appError('validate', 'VALIDATION', 'x') }) }
      })
    ).rejects.toThrowError(/该集还没有导入剧本/)
    projects.close({ path: projectPath })
  })
})
