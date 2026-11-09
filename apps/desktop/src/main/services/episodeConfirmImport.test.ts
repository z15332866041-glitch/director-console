import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createEpisodeService } from './episodeService'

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

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-ep-confirm-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '一部剧多集', path: join(root, 'proj') }).project
  const script = createScriptService({ getDb: (p) => projects.getDb(p) })
  const episodes = createEpisodeService({ getDb: (p) => projects.getDb(p) })
  const src = join(root, '三集.txt')
  writeFileSync(src, THREE_EPISODES, 'utf-8')
  const preview = await script.importScript({ projectPath: project.path, sourcePath: src })
  return { root, projects, project, script, episodes, src, preview }
}

function episodeRows(projects: ReturnType<typeof createProjectService>, projectPath: string) {
  const db = projects.getDb(projectPath)!
  return db.prepare('SELECT id, no, title, status FROM episode ORDER BY no').all() as {
    id: string
    no: number
    title: string
    status: string
  }[]
}

describe('script.importEpisodesConfirm（确认落库 + 幂等）', () => {
  it('按集写入 episode / script_doc / 剧本/集/第NN集.md', async () => {
    const { projects, project, script, src, preview } = await setup()

    // 预览阶段不落库：仍是项目创建时的默认集 + 占位剧本
    expect(preview.needsConfirm).toBe(true)
    expect(preview.episodes.map((e) => e.no)).toEqual([1, 2, 3])
    expect(preview.episodes.every((e) => e.text.trim().length > 0)).toBe(true)
    expect(episodeRows(projects, project.path)).toHaveLength(1)

    const result = script.importEpisodesConfirm({
      projectPath: project.path,
      episodes: preview.episodes.map((e) => ({ no: e.no, title: e.title, text: e.text })),
      sourcePath: src,
      encoding: preview.encoding
    })

    expect(result.episodes).toHaveLength(3)
    expect(result.episodes.map((e) => e.no)).toEqual([1, 2, 3])
    expect(new Set(result.episodes.map((e) => e.id)).size).toBe(3)
    expect(result.episodes.every((e) => e.chars > 0)).toBe(true)

    const episodes = episodeRows(projects, project.path)
    expect(episodes).toHaveLength(3)
    expect(episodes.map((e) => e.id)).toEqual(result.episodes.map((e) => e.id))
    expect(episodes.map((e) => e.title)).toEqual(['第1集 开端', '第2集 对峙', '第3集 结局'])
    expect(episodes.every((e) => e.status === 'scripted')).toBe(true)

    const db = projects.getDb(project.path)!
    const docs = db
      .prepare('SELECT id, episode_id, structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid')
      .all() as { id: string; episode_id: string; structured: string }[]
    expect(docs).toHaveLength(3)
    expect(new Set(docs.map((d) => d.episode_id))).toEqual(new Set(episodes.map((e) => e.id)))
    const first = JSON.parse(docs[0]!.structured) as { raw: string; stats: { chars: number } }
    expect(first.raw).toContain('便利店门口')
    expect(first.stats.chars).toBeGreaterThan(0)

    for (const no of [1, 2, 3]) {
      const file = join(project.path, '剧本', '集', `第0${no}集.md`)
      expect(existsSync(file)).toBe(true)
      expect(readFileSync(file, 'utf-8')).toContain(`第${no}集`)
    }
    projects.close({ path: project.path })
  })

  it('重复确认同集号：更新而不是重复插入', async () => {
    const { projects, project, script, preview } = await setup()
    const items = preview.episodes.map((e) => ({ no: e.no, title: e.title, text: e.text }))
    const first = script.importEpisodesConfirm({ projectPath: project.path, episodes: items })

    // 第二次：改标题 + 改正文，再次确认
    const second = script.importEpisodesConfirm({
      projectPath: project.path,
      episodes: items.map((e) => ({ ...e, title: `${e.title}（修订）`, text: `${e.text}\n新增一行` }))
    })

    expect(second.episodes.map((e) => e.id)).toEqual(first.episodes.map((e) => e.id))
    expect(second.episodes[0]?.title).toBe('第1集 开端（修订）')
    expect(second.episodes[0]!.chars).toBeGreaterThan(first.episodes[0]!.chars)

    const episodes = episodeRows(projects, project.path)
    expect(episodes).toHaveLength(3)
    expect(episodes.map((e) => e.title)).toEqual(['第1集 开端（修订）', '第2集 对峙（修订）', '第3集 结局（修订）'])

    const db = projects.getDb(project.path)!
    const count = db.prepare('SELECT COUNT(*) AS c FROM script_doc WHERE structured IS NOT NULL').get() as {
      c: number
    }
    expect(count.c).toBe(3)
    const file = readFileSync(join(project.path, '剧本', '集', '第01集.md'), 'utf-8')
    expect(file).toContain('新增一行')
    projects.close({ path: project.path })
  })

  it('重复确认不会把已出分镜/已交付的集打回 scripted', async () => {
    const { projects, project, script, episodes, preview } = await setup()
    const items = preview.episodes.map((e) => ({ no: e.no, title: e.title, text: e.text }))
    const created = script.importEpisodesConfirm({ projectPath: project.path, episodes: items })
    episodes.setStatus({ projectPath: project.path, id: created.episodes[1]!.id, status: 'storyboarded' })

    script.importEpisodesConfirm({ projectPath: project.path, episodes: items })
    const after = episodeRows(projects, project.path)
    expect(after.find((e) => e.no === 1)?.status).toBe('scripted')
    expect(after.find((e) => e.no === 2)?.status).toBe('storyboarded')
    projects.close({ path: project.path })
  })

  it('同一批里集号重复直接拒绝，且不写库', async () => {
    const { projects, project, script, preview } = await setup()
    const items = preview.episodes.map((e) => ({ no: e.no, title: e.title, text: e.text }))
    expect(() =>
      script.importEpisodesConfirm({
        projectPath: project.path,
        episodes: [items[0]!, { ...items[1]!, no: 1 }]
      })
    ).toThrow(/集号重复/)
    expect(episodeRows(projects, project.path)).toHaveLength(1)
    const db = projects.getDb(project.path)!
    const docs = db.prepare('SELECT COUNT(*) AS c FROM script_doc WHERE structured IS NOT NULL').get() as {
      c: number
    }
    expect(docs.c).toBe(0)
    projects.close({ path: project.path })
  })

  it('空正文 / 非法集号直接拒绝', async () => {
    const { projects, project, script } = await setup()
    expect(() =>
      script.importEpisodesConfirm({ projectPath: project.path, episodes: [{ no: 1, title: '第1集', text: '   ' }] })
    ).toThrow(/正文为空/)
    expect(() =>
      script.importEpisodesConfirm({ projectPath: project.path, episodes: [{ no: 0, title: '第0集', text: '内容' }] })
    ).toThrow(/集号必须是正整数/)
    projects.close({ path: project.path })
  })
})

describe('script.importEpisodesConfirm（合并集）', () => {
  /** 合并前两集：集号取第一个，标题沿用第一集，正文空行拼接 */
  function mergedItems(preview: Awaited<ReturnType<typeof setup>>['preview']) {
    const first = preview.episodes[0]!
    const second = preview.episodes[1]!
    const third = preview.episodes[2]!
    return {
      mergedText: `${first.text}\n\n${second.text}`,
      items: [
        { no: first.no, title: first.title, text: `${first.text}\n\n${second.text}` },
        { no: third.no, title: third.title, text: third.text }
      ]
    }
  }

  it('合并 2 集→1 集：集数、正文顺序与字数都正确', async () => {
    const { projects, project, script, preview } = await setup()
    const { mergedText, items } = mergedItems(preview)
    const result = script.importEpisodesConfirm({ projectPath: project.path, episodes: items })

    expect(result.episodes).toHaveLength(2)
    expect(result.episodes.map((e) => e.no)).toEqual([1, 3])
    expect(result.episodes[0]!.chars).toBe(mergedText.length)

    const episodes = episodeRows(projects, project.path)
    expect(episodes.map((e) => e.no)).toEqual([1, 3])

    const file = readFileSync(join(project.path, '剧本', '集', '第01集.md'), 'utf-8')
    expect(file).toContain('便利店门口')
    expect(file).toContain('街道')
    // 顺序：第一集正文在前，第二集在后
    expect(file.indexOf('便利店门口')).toBeLessThan(file.indexOf('街道'))
    expect(file.length).toBe(mergedText.length)

    // 第 2 集（原第 3 集）没有被合并进来
    const thirdFile = readFileSync(join(project.path, '剧本', '集', '第03集.md'), 'utf-8')
    expect(thirdFile).toContain('巷口')
    expect(thirdFile).not.toContain('街道')
    projects.close({ path: project.path })
  })

  it('合并后再确认同集号：更新而不是重复建集', async () => {
    const { projects, project, script, preview } = await setup()
    const { items } = mergedItems(preview)
    const first = script.importEpisodesConfirm({ projectPath: project.path, episodes: items })
    const second = script.importEpisodesConfirm({
      projectPath: project.path,
      episodes: items.map((item) => ({ ...item, title: `${item.title}（合并版）` }))
    })

    expect(second.episodes.map((e) => e.id)).toEqual(first.episodes.map((e) => e.id))
    expect(second.episodes[0]?.title).toBe('第1集 开端（合并版）')
    const episodes = episodeRows(projects, project.path)
    expect(episodes).toHaveLength(2)

    const db = projects.getDb(project.path)!
    const docs = db.prepare('SELECT COUNT(*) AS c FROM script_doc WHERE structured IS NOT NULL').get() as {
      c: number
    }
    expect(docs.c).toBe(2)
    projects.close({ path: project.path })
  })

  it('合并后的集号与同批其它集冲突时报中文错误且不写库', async () => {
    const { projects, project, script, preview } = await setup()
    const { mergedText, items } = mergedItems(preview)
    // 模拟合并结果集号没有收敛：第 1 集同时出现两次
    const conflictItems = [...items, { no: 1, title: '重复的第一集', text: mergedText }]
    expect(() => script.importEpisodesConfirm({ projectPath: project.path, episodes: conflictItems })).toThrow(
      /集号重复：第 1 集；同一批里每集只能出现一次，合并后的集号不能与其它集冲突/
    )
    expect(episodeRows(projects, project.path)).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('合并后的超长正文不截断', async () => {
    const { projects, project, script } = await setup()
    const longA = `第1集 长正文\n第1场 门口\n${'甲'.repeat(60000)}`
    const longB = `第2集 长正文\n第1场 街道\n${'乙'.repeat(60000)}`
    const mergedText = `${longA}\n\n${longB}`
    const result = script.importEpisodesConfirm({
      projectPath: project.path,
      episodes: [{ no: 1, title: '合并长文', text: mergedText }]
    })
    expect(result.episodes[0]!.chars).toBe(mergedText.length)

    const db = projects.getDb(project.path)!
    const row = db
      .prepare('SELECT structured FROM script_doc WHERE structured IS NOT NULL ORDER BY rowid DESC LIMIT 1')
      .get() as { structured: string }
    const parsed = JSON.parse(row.structured) as { raw: string; stats: { chars: number } }
    expect(parsed.raw.length).toBe(mergedText.length)
    expect(parsed.stats.chars).toBe(mergedText.length)
    const file = readFileSync(join(project.path, '剧本', '集', '第01集.md'), 'utf-8')
    expect(file.length).toBe(mergedText.length)
    projects.close({ path: project.path })
  })
})
