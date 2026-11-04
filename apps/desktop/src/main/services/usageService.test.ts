import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createUsageService } from './usageService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-usage-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project, usage: createUsageService({ getDb: (p) => projects.getDb(p) }) }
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
})
