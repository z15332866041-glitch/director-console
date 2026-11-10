import { mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createVlmService } from './vlmService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-vlm-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project, vlm: createVlmService({ getDb: (p) => projects.getDb(p) }) }
}

describe('vlmService', () => {
  it('enabled by default; refuses only after explicit disable', async () => {
    const { projects, project, vlm } = setup()
    const r = await vlm.check({
      projectPath: project.path,
      images: ['a.png'],
      analyze: async () => ({ ok: true as const, data: [{ image: 'a.png', verdict: 'pass' as const, reason: 'ok' }] })
    })
    expect(r.findings).toHaveLength(1)
    vlm.setEnabled({ projectPath: project.path, enabled: false })
    await expect(
      vlm.check({ projectPath: project.path, images: ['a.png'], analyze: async () => ({ ok: true, data: [] }) })
    ).rejects.toThrowError(/关闭/)
    projects.close({ path: project.path })
  })

  it('checks images and writes report with cost', async () => {
    const { projects, project, vlm } = setup()
    vlm.setEnabled({ projectPath: project.path, enabled: true, costPerCheck: 2 })
    const r = await vlm.check({
      projectPath: project.path,
      images: ['a.png', 'b.png'],
      analyze: async () => ({
        ok: true as const,
        data: [{ image: 'a.png', verdict: 'suspect' as const, reason: '多手指' }]
      })
    })
    expect(r.cost).toBe(4)
    expect(r.findings).toHaveLength(1)
    expect(existsSync(join(project.path, '质检', 'VLM抽检.json'))).toBe(true)
    projects.close({ path: project.path })
  })
})
