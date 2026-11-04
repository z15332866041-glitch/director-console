import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createDiagnosticsService } from './diagnosticsService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-diag-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project }
}

describe('diagnosticsService', () => {
  it('reports sidecar and database status', async () => {
    const { projects, project } = setup()
    const diag = createDiagnosticsService({
      getDb: (p) => projects.getDb(p),
      pingSidecar: async () => ({ ok: true, version: '0.1.0' }),
      listKeys: () => [{ provider: 'openai', present: true, hint: '****' } as never],
      templatesDir: () => project.path,
      paths: () => ({ ocr: [], face: [], asrModel: [], ffmpeg: [], python: [] })
    })
    const r = await diag.run({ projectPath: project.path })
    expect(r.items.find((i) => i.name === 'Python sidecar')?.ok).toBe(true)
    expect(r.items.find((i) => i.name === '项目数据库')?.detail).toContain('user_version=')
    expect(r.items.length).toBeGreaterThanOrEqual(8)
    expect(r.items.find((i) => i.name === '密钥 · LLM / VLM')?.ok).toBe(true)
    expect(r.items.find((i) => i.name === 'OCR 模型')?.ok).toBe(false)
    projects.close({ path: project.path })
  })
})
