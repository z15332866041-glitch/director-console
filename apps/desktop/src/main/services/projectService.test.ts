import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'

function makeService(): ReturnType<typeof createProjectService> {
  const root = mkdtempSync(join(tmpdir(), 'dc-proj-'))
  return createProjectService({ recentFile: join(root, 'recent.json') })
}

describe('projectService', () => {
  it('creates project dir and db', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const p = svc.create({ name: '测试剧', path: join(base, 'proj') })
    expect(p.id).toBeTruthy()
    expect(p.aspect).toBe('16:9')
    const db = svc.getDb(p.path)
    expect(db).not.toBeNull()
    svc.close({ path: p.path })
  })

  it('rejects non-empty directory', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const target = join(base, 'proj')
    svc.create({ name: 'a', path: target })
    expect(() => svc.create({ name: 'b', path: target })).toThrowError(/目录非空/)
  })

  it('opens existing project and lists recent', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const target = join(base, 'proj')
    const created = svc.create({ name: '剧', path: target })
    svc.close({ path: target })
    const opened = svc.open({ path: target })
    expect(opened.id).toBe(created.id)
    const recent = svc.listRecent()
    expect(recent[0]?.path).toBe(target)
    svc.close({ path: target })
  })

  it('reports missing project', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    expect(() => svc.open({ path: join(base, 'nope') })).toThrowError(/未找到项目库/)
  })

  it('supports chinese and spaces in path', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const target = join(base, '中文 项目')
    const p = svc.create({ name: '剧', path: target })
    expect(p.path).toBe(target)
    svc.close({ path: target })
  })

  it('rejects relative path', () => {
    const svc = makeService()
    expect(() => svc.create({ name: 'x', path: 'relative/dir' })).toThrowError(/绝对路径/)
  })
})
