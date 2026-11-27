import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'

function makeService(): ReturnType<typeof createProjectService> {
  const root = mkdtempSync(join(tmpdir(), 'dc-proj-'))
  return createProjectService({ recentFile: join(root, 'recent.json') })
}

describe('project copy', () => {
  it('opens a copied project folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-copy-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const created = projects.create({ name: '剧', path: join(root, 'a') }).project
    projects.close({ path: created.path })
    const dst = join(root, 'b')
    cpSync(created.path, dst, { recursive: true })
    const opened = projects.open({ path: dst })
    expect(opened.name).toBe('剧')
    expect(projects.getDb(dst)).not.toBeNull()
    projects.close({ path: dst })
  })
})

describe('projectService', () => {
  it('creates project dir and db', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const p = svc.create({ name: '测试剧', path: join(base, 'proj') }).project
    expect(p.id).toBeTruthy()
    expect(p.aspect).toBe('16:9')
    const db = svc.getDb(p.path)
    expect(db).not.toBeNull()
    svc.close({ path: p.path })
  })

  it('creates skeleton and initial commit', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const { project, warnings } = svc.create({ name: '剧', path: join(base, 'proj') })
    expect(warnings).toEqual([])
    expect(existsSync(join(project.path, '.git'))).toBe(true)
    expect(existsSync(join(project.path, '剧本', '迭代'))).toBe(true)
    expect(existsSync(join(project.path, '视频素材输出', '_历史版本'))).toBe(true)
    const log = execFileSync('git', ['log', '--oneline'], { cwd: project.path, encoding: 'utf-8' })
    expect(log).toContain('[①项目]')
    svc.close({ path: project.path })
  })

  it('project folder is portable', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const { project } = svc.create({ name: '剧', path: join(base, 'proj') })
    svc.close({ path: project.path })
    const copy = join(base, 'copied')
    cpSync(project.path, copy, { recursive: true })
    const reopened = svc.open({ path: copy })
    expect(reopened.id).toBe(project.id)
    expect(existsSync(join(copy, '.director', 'app.db'))).toBe(true)
    svc.close({ path: copy })
  })

  it('rejects non-empty directory', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const target = join(base, 'proj')
    svc.create({ name: 'a', path: target })
    expect(() => svc.create({ name: 'b', path: target })).toThrowError(/不能作为新项目目录/)
  })

  it('opens existing project and lists recent', () => {
    const svc = makeService()
    const base = mkdtempSync(join(tmpdir(), 'dc-target-'))
    const target = join(base, 'proj')
    const created = svc.create({ name: '剧', path: target }).project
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
    const p = svc.create({ name: '剧', path: target }).project
    expect(p.path).toBe(target)
    svc.close({ path: target })
  })

  it('rejects relative path', () => {
    const svc = makeService()
    expect(() => svc.create({ name: 'x', path: 'relative/dir' })).toThrowError(/绝对路径/)
  })

  it('目录非空时提示改用「导入项目」打开，而不是让用户干瞪眼', () => {
    const svc = makeService()
    const dir = join(mkdtempSync(join(tmpdir(), 'dc-proj-busy-')), '已有内容')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'a.txt'), 'x', 'utf-8')
    expect(() => svc.create({ name: '撞库', path: dir })).toThrowError(/导入项目/)
  })

  it('最近项目按目录去重：同一项目用 / 和 \\ 两种写法打开只留一条', () => {
    const svc = makeService()
    const root = mkdtempSync(join(tmpdir(), 'dc-proj-dedupe-'))
    const dir = join(root, 'proj')
    const project = svc.create({ name: '去重', path: dir }).project
    const withSlash = project.path.replace(/\\/g, '/')
    svc.open({ path: withSlash })
    const list = svc.listRecent()
    expect(list.filter((r) => r.name === '去重')).toHaveLength(1)
  })
})
