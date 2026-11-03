import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-script-'))
  const svc = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = svc.create({ name: '剧', path: join(root, 'proj') }).project
  return { root, svc, project }
}

describe('scriptService', () => {
  it('imports, copies and stores structured', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。\n第2场 街道\n（空镜）', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    const r = await script.importScript({ projectPath: project.path, sourcePath: src })
    expect(r.structured.scenes).toHaveLength(2)
    expect(sortedFiles(join(project.path, '剧本', '导入'))).toContain('a.txt')
    expect(readFileSync(join(project.path, '剧本', '正文.md'), 'utf-8')).toContain('第1场')
    const got = script.get({ projectPath: project.path })
    expect((got?.structured as { raw: string }).raw).toContain('小明')
    svc.close({ path: project.path })
  })

  it('errors without open project', async () => {
    const { root, svc } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, 'x', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    await expect(script.importScript({ projectPath: join(root, 'nope'), sourcePath: src })).rejects.toThrowError(/先打开项目/)
  })
})

function sortedFiles(dir: string): string[] {
  return readdirSync(dir)
}
