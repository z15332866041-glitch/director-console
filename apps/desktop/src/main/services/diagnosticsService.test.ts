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

  it('treats ASR model and ASR Python as optional capabilities', async () => {
    const { projects, project } = setup()
    try {
      const diag = createDiagnosticsService({
        getDb: (p) => projects.getDb(p),
        pingSidecar: async () => ({ ok: true, version: '0.1.0' }),
        listKeys: () => [{ provider: 'openai', present: true, hint: '****' } as never],
        templatesDir: () => project.path,
        paths: () => ({ ocr: [], face: [], asrModel: [], ffmpeg: [], python: [] })
      })
      const r = await diag.run({ projectPath: project.path })

      // Git 自检项已随 Git 能力整体移除
      expect(r.items.find((i) => i.name === 'Git')).toBeUndefined()

      const asr = r.items.find((i) => i.name === 'ASR 模型')
      expect(asr?.ok).toBe(false)
      expect(asr?.optional).toBe(true)
      expect(asr?.detail).toContain('不影响出片')
      expect(r.items.find((i) => i.name === 'ASR Python')?.optional).toBe(true)

      // 两项都不再计入 failCount（只算 optionalFail）
      for (const name of ['ASR 模型', 'ASR Python']) {
        expect(r.items.find((i) => i.name === name && !i.ok && !i.optional)).toBeUndefined()
      }
      expect(r.optionalFail).toBeGreaterThanOrEqual(2)
      expect(r.failCount).toBe(r.items.filter((i) => !i.ok && !i.optional).length)
    } finally {
      projects.close({ path: project.path })
    }
  })
})
