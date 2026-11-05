import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { applyExtractedCharacters, createCharacterService } from './characterService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-char-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const characters = createCharacterService({ getDb: (p) => projects.getDb(p) })
  return { root, projects, project, characters }
}

describe('characterService appearance', () => {
  it('stores appearance on create and returns it from list', () => {
    const { projects, project, characters } = setup()
    const created = characters.upsert({
      projectPath: project.path,
      name: '小明',
      importance: 'lead',
      appearance: '30 岁男性，方脸，短寸头，深灰夹克'
    })
    expect(created.appearance).toBe('30 岁男性，方脸，短寸头，深灰夹克')
    const listed = characters.list({ projectPath: project.path })
    expect(listed.find((c) => c.name === '小明')?.appearance).toBe('30 岁男性，方脸，短寸头，深灰夹克')
    projects.close({ path: project.path })
  })

  it('updates appearance without resetting importance and allows clearing it', () => {
    const { projects, project, characters } = setup()
    characters.upsert({ projectPath: project.path, name: '保安', importance: 'npc', appearance: '50 岁男性，圆脸，秃顶' })
    const updated = characters.upsert({ projectPath: project.path, name: '保安', appearance: '52 岁男性，圆脸，秃顶，蓝色制服' })
    expect(updated.importance).toBe('npc')
    expect(updated.appearance).toBe('52 岁男性，圆脸，秃顶，蓝色制服')
    const cleared = characters.upsert({ projectPath: project.path, name: '保安', appearance: '' })
    expect(cleared.appearance).toBe('')
    expect(cleared.importance).toBe('npc')
    projects.close({ path: project.path })
  })

  it('applies extracted characters: inserts missing, updates appearance, keeps importance', () => {
    const { projects, project, characters } = setup()
    characters.upsert({ projectPath: project.path, name: '保安', importance: 'npc', aliases: ['老保'] })
    const db = projects.getDb(project.path)
    expect(db).not.toBeNull()
    const written = applyExtractedCharacters(db!, [
      { name: '保安', aliases: ['老保', '门卫'], appearance: '50 岁男性，圆脸，秃顶，蓝色制服' },
      { name: '小明', aliases: ['明明'], appearance: '30 岁男性，方脸，短寸头，深灰夹克' },
      { name: '  ' },
      { name: '无外形' }
    ])
    // 空名字跳过，其余 3 个（含无外形的）都算写入
    expect(written).toBe(3)
    const list = characters.list({ projectPath: project.path })
    const security = list.find((c) => c.name === '保安')
    expect(security?.importance).toBe('npc')
    expect(security?.aliases).toEqual(['老保', '门卫'])
    expect(security?.appearance).toBe('50 岁男性，圆脸，秃顶，蓝色制服')
    expect(list.find((c) => c.name === '小明')?.appearance).toBe('30 岁男性，方脸，短寸头，深灰夹克')
    expect(list.find((c) => c.name === '无外形')?.appearance).toBeNull()
    projects.close({ path: project.path })
  })
})
