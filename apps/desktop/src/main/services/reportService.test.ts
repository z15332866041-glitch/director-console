import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createReportService } from './reportService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-report-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project, report: createReportService({ getDb: (p) => projects.getDb(p) }) }
}

describe('reportService', () => {
  it('generates md and manifest', () => {
    const { projects, project, report } = setup()
    const r = report.generate({ projectPath: project.path })
    expect(r.counts.segments).toBe(0)
    const got = report.get({ projectPath: project.path })
    expect(got.md).toContain('# 生产报告')
    expect(got.manifest).toMatchObject({ project: '剧' })
    projects.close({ path: project.path })
  })
})
