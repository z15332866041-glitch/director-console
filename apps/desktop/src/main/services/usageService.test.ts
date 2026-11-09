import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createEpisodeService } from './episodeService'
import { createProjectService } from './projectService'
import { createUsageService } from './usageService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-usage-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const episodes = createEpisodeService({ getDb: (p) => projects.getDb(p) })
  return {
    projects,
    project,
    episodes,
    usage: createUsageService({ getDb: (p) => projects.getDb(p) })
  }
}

describe('usageService', () => {
  it('records and lists by kind', () => {
    const { projects, project, usage } = setup()
    usage.record({ projectPath: project.path, kind: 'llm', provider: 'opencode', model: 'deepseek', promptTokens: 100, completionTokens: 20 })
    usage.record({ projectPath: project.path, kind: 'image', provider: 'agnes', costAmount: 0.02, costUnit: 'usd' })
    expect(usage.list({ projectPath: project.path })).toHaveLength(2)
    const llm = usage.list({ projectPath: project.path, kind: 'llm' })
    expect(llm).toHaveLength(1)
    expect(llm[0]?.promptTokens).toBe(100)
    projects.close({ path: project.path })
  })

  it('summarizes tokens and cost', () => {
    const { projects, project, usage } = setup()
    usage.record({ projectPath: project.path, kind: 'llm', provider: 'a', promptTokens: 10, completionTokens: 5 })
    usage.record({ projectPath: project.path, kind: 'llm', provider: 'a', promptTokens: 20, completionTokens: 5 })
    const s = usage.summary({ projectPath: project.path })
    expect(s.totals[0]?.promptTokens).toBe(30)
    expect(s.byProvider[0]?.count).toBe(2)
    projects.close({ path: project.path })
  })

  it('写入带集：每条账记住所属集，无集上下文留空', () => {
    const { projects, project, usage } = setup()
    usage.record({ projectPath: project.path, kind: 'llm', episodeId: 'ep-1', promptTokens: 1, completionTokens: 1 })
    usage.record({ projectPath: project.path, kind: 'image', episodeId: 'ep-2', costAmount: 1, costUnit: 'usd' })
    usage.record({ projectPath: project.path, kind: 'llm' }) // 全局设置/连通性测试：无集上下文
    const entries = usage.list({ projectPath: project.path })
    expect(entries).toHaveLength(3)
    expect(entries.find((e) => e.episodeId === 'ep-1')?.kind).toBe('llm')
    expect(entries.find((e) => e.episodeId === 'ep-2')?.kind).toBe('image')
    expect(entries.find((e) => e.episodeId === null)?.kind).toBe('llm')
    projects.close({ path: project.path })
  })

  it('按集过滤列表与汇总；不传 = 全项目', () => {
    const { projects, project, episodes, usage } = setup()
    const ep1 = episodes.create({ projectPath: project.path, title: '第 1 集' })
    const ep2 = episodes.create({ projectPath: project.path, title: '第 2 集' })

    usage.record({ projectPath: project.path, kind: 'llm', episodeId: ep1.id, provider: 'a', promptTokens: 10, completionTokens: 1 })
    usage.record({ projectPath: project.path, kind: 'llm', episodeId: ep2.id, provider: 'a', promptTokens: 200, completionTokens: 20 })
    usage.record({ projectPath: project.path, kind: 'video', episodeId: ep2.id, provider: 'runninghub', costAmount: 104, costUnit: 'coins' })
    usage.record({ projectPath: project.path, kind: 'llm', provider: 'a', promptTokens: 7, completionTokens: 3 }) // 全项目

    // 本集：只看到本集
    const ep1List = usage.list({ projectPath: project.path, episodeId: ep1.id })
    expect(ep1List).toHaveLength(1)
    expect(ep1List[0]?.promptTokens).toBe(10)
    const ep2List = usage.list({ projectPath: project.path, episodeId: ep2.id })
    expect(ep2List).toHaveLength(2)
    expect(ep2List.map((e) => e.kind).sort()).toEqual(['llm', 'video'])

    // 本集汇总：两集数据不同
    const ep1Sum = usage.summary({ projectPath: project.path, episodeId: ep1.id })
    const ep2Sum = usage.summary({ projectPath: project.path, episodeId: ep2.id })
    expect(ep1Sum.totals.map((t) => [t.kind, t.count])).toEqual([['llm', 1]])
    expect(ep2Sum.totals.map((t) => [t.kind, t.count]).sort()).toEqual([
      ['llm', 1],
      ['video', 1]
    ])
    expect(ep2Sum.totals.find((t) => t.kind === 'video')?.cost).toBe(104)

    // 不传 = 全项目：含无集归属的历史账目
    const all = usage.summary({ projectPath: project.path })
    expect(all.totals.reduce((sum, t) => sum + t.count, 0)).toBe(4)
    expect(usage.list({ projectPath: project.path })).toHaveLength(4)

    // 类型 + 集同时过滤
    expect(usage.list({ projectPath: project.path, episodeId: ep2.id, kind: 'video' })).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('删集不再引用账目：历史用量置为全项目口径', () => {
    const { projects, project, episodes, usage } = setup()
    const ep1 = episodes.create({ projectPath: project.path, title: '第 1 集' })
    const ep2 = episodes.create({ projectPath: project.path, title: '第 2 集' })
    usage.record({ projectPath: project.path, kind: 'llm', episodeId: ep2.id, promptTokens: 5, completionTokens: 5 })
    episodes.remove({ projectPath: project.path, id: ep2.id })
    expect(usage.list({ projectPath: project.path, episodeId: ep2.id })).toHaveLength(0)
    const all = usage.list({ projectPath: project.path })
    expect(all).toHaveLength(1)
    expect(all[0]?.episodeId).toBeNull()
    expect(ep1.id).toBeTruthy()
    projects.close({ path: project.path })
  })
})
