import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createReconcileService } from './reconcileService'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-rec-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const src = join(root, 'a.txt')
  writeFileSync(src, '第1场 客厅\n小明：走。\n小红：等一下', 'utf-8')
  const script = createScriptService({ getDb: (p) => projects.getDb(p) })
  await script.importScript({ projectPath: project.path, sourcePath: src })
  await script.extract({
    projectPath: project.path,
    llm: {
      completeJson: async <T,>(_r: unknown, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({
          docType: 'prose',
          characters: [],
          scenes: [],
          dialogue: [
            { id: 'd1', sceneIndex: 1, speaker: '小明', text: '走。' },
            { id: 'd2', sceneIndex: 1, speaker: '小红', text: '等一下' }
          ],
          suggestions: []
        })
      })
    }
  })
  return { projects, project, rec: createReconcileService({ getDb: (p) => projects.getDb(p) }) }
}

describe('reconcileService', () => {
  it('matches transcript and writes report', async () => {
    const { projects, project, rec } = await setup()
    const r = rec.run({ projectPath: project.path, transcript: '走\n等一吓' })
    expect(r.matched).toHaveLength(1)
    expect(r.mismatched).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('rejects empty transcript', async () => {
    const { projects, project, rec } = await setup()
    expect(() => rec.run({ projectPath: project.path, transcript: '  ' })).toThrowError(/为空/)
    projects.close({ path: project.path })
  })
})
