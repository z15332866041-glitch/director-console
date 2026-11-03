import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createAuditService } from './auditService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-audit-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project, audit: createAuditService({ getDb: (p) => projects.getDb(p) }) }
}

describe('auditService', () => {
  it('records and lists newest first', () => {
    const { projects, project, audit } = setup()
    audit.record({ projectPath: project.path, action: 'generation.start', target: 'segment:1' })
    audit.record({ projectPath: project.path, action: 'preflight', target: 'batch:1' })
    const list = audit.list({ projectPath: project.path })
    expect(list).toHaveLength(2)
    expect(list[0]?.action).toBe('preflight')
    projects.close({ path: project.path })
  })

  it('redacts secrets in payload', () => {
    const { projects, project, audit } = setup()
    audit.record({
      projectPath: project.path,
      action: 'settings.setKey',
      payload: { apiKey: 'sk-abcdefgh', note: 'Bearer x.y' }
    })
    const [row] = audit.list({ projectPath: project.path })
    const payload = row?.payload as { apiKey: string; note: string }
    expect(payload.apiKey).toBe('***')
    expect(payload.note).not.toContain('Bearer x.y')
    projects.close({ path: project.path })
  })
})
