import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { ensureNarrator, readNarrator, setNarratorUseLead } from './narrator'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-narrator-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  return { projects, project, db }
}

function count(db: ReturnType<typeof setup>['db'], sql: string): number {
  return Number((db.prepare(sql).get() as { c: number }).c)
}

describe('ensureNarrator', () => {
  it('新建项目自动有一条旁白，且重复调用幂等', () => {
    const { projects, project, db } = setup()
    const first = readNarrator(db)
    expect(first?.name).toBe('旁白')
    expect(count(db, 'SELECT COUNT(*) AS c FROM character WHERE is_narrator = 1')).toBe(1)

    const a = ensureNarrator(db)
    const b = ensureNarrator(db)
    expect(a?.id).toBe(first?.id)
    expect(b?.id).toBe(first?.id)
    expect(count(db, "SELECT COUNT(*) AS c FROM character WHERE name = '旁白'")).toBe(1)
    expect(count(db, 'SELECT COUNT(*) AS c FROM character WHERE is_narrator = 1')).toBe(1)
    projects.close({ path: project.path })
  })

  it('唯一索引挡住第二条旁白', () => {
    const { projects, project, db } = setup()
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    expect(() =>
      db
        .prepare(
          "INSERT INTO character (id, project_id, name, aliases, importance, is_narrator) VALUES ('dup', ?, '第二个旁白', '[]', 'support', 1)"
        )
        .run(pid)
    ).toThrow()
    projects.close({ path: project.path })
  })

  it('旧项目里已有的同名角色原地转正，不新增一条', () => {
    const { projects, project, db } = setup()
    db.prepare('DELETE FROM character WHERE is_narrator = 1').run()
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    db.prepare("INSERT INTO character (id, project_id, name, aliases, importance) VALUES ('legacy', ?, '旁白', '[]', 'support')").run(pid)

    const narrator = ensureNarrator(db)
    expect(narrator?.id).toBe('legacy')
    expect(count(db, "SELECT COUNT(*) AS c FROM character WHERE name = '旁白'")).toBe(1)
    expect(count(db, 'SELECT COUNT(*) AS c FROM character WHERE is_narrator = 1')).toBe(1)
    projects.close({ path: project.path })
  })

  it('「旁白使用主角音色」可切换并持久化', () => {
    const { projects, project, db } = setup()
    expect(readNarrator(db)?.useLead).toBe(false)
    expect(setNarratorUseLead(db, true)?.useLead).toBe(true)
    expect(readNarrator(db)?.useLead).toBe(true)
    expect(setNarratorUseLead(db, false)?.useLead).toBe(false)
    projects.close({ path: project.path })
  })
})
