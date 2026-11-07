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

  it('writes extracted voice prompt/preview only into blank fields, never over manual edits', () => {
    const { projects, project, characters } = setup()
    characters.upsert({ projectPath: project.path, name: '保安', importance: 'npc' })
    const db = projects.getDb(project.path)!
    // 用户手改过的音色字段
    db.prepare('UPDATE character SET voice_prompt = ?, voice_preview = ? WHERE name = ?').run('手改音色', '手改试听', '保安')
    applyExtractedCharacters(db, [
      { name: '保安', voicePrompt: '抽取音色', voicePreview: '抽取试听' },
      { name: '小明', voicePrompt: '三十岁男性，中低音，磁性，胸腔共鸣厚', voicePreview: '我叫小明，三十岁，城南人。' }
    ])
    const security = db.prepare('SELECT voice_prompt, voice_preview FROM character WHERE name = ?').get('保安') as {
      voice_prompt: string
      voice_preview: string
    }
    expect(security.voice_prompt).toBe('手改音色')
    expect(security.voice_preview).toBe('手改试听')
    const ming = db.prepare('SELECT voice_prompt, voice_preview FROM character WHERE name = ?').get('小明') as {
      voice_prompt: string
      voice_preview: string
    }
    expect(ming.voice_prompt).toBe('三十岁男性，中低音，磁性，胸腔共鸣厚')
    expect(ming.voice_preview).toBe('我叫小明，三十岁，城南人。')

    // 旁白走固定条目：音色字段同样只补空值
    applyExtractedCharacters(db, [{ name: '旁白', voicePrompt: '旁白音色', voicePreview: '旁白试听' }])
    const narrator = db
      .prepare('SELECT voice_prompt, voice_preview FROM character WHERE is_narrator = 1')
      .get() as { voice_prompt: string; voice_preview: string }
    expect(narrator.voice_prompt).toBe('旁白音色')
    expect(narrator.voice_preview).toBe('旁白试听')
    applyExtractedCharacters(db, [{ name: '旁白', voicePrompt: '新的旁白音色', voicePreview: '新的旁白试听' }])
    const again = db
      .prepare('SELECT voice_prompt, voice_preview FROM character WHERE is_narrator = 1')
      .get() as { voice_prompt: string; voice_preview: string }
    expect(again.voice_prompt).toBe('旁白音色')
    expect(again.voice_preview).toBe('旁白试听')
    projects.close({ path: project.path })
  })
})

describe('characterService 旁白', () => {
  it('list 自动补旁白并置顶，重复 list 仍只有一条', () => {
    const { projects, project, characters } = setup()
    const list = characters.list({ projectPath: project.path })
    expect(list[0]?.isNarrator).toBe(true)
    expect(list[0]?.name).toBe('旁白')
    const again = characters.list({ projectPath: project.path })
    expect(again.filter((c) => c.isNarrator)).toHaveLength(1)
    projects.close({ path: project.path })
  })

  it('旁白可以没有任何人设图，upsert 不改重要度与外形', () => {
    const { projects, project, characters } = setup()
    const before = characters.list({ projectPath: project.path }).find((c) => c.isNarrator)
    expect(before?.appearance).toBeNull()
    expect(before?.samples).toEqual([])
    const after = characters.upsert({ projectPath: project.path, name: '旁白', importance: 'lead', appearance: '不该写入' })
    expect(after.isNarrator).toBe(true)
    expect(after.importance).toBe(before?.importance)
    expect(after.appearance).toBeNull()
    projects.close({ path: project.path })
  })

  it('抽取出的叙述者并入旁白别名，不单独建角色、不写外形', () => {
    const { projects, project, characters } = setup()
    const db = projects.getDb(project.path)!
    applyExtractedCharacters(db, [{ name: '叙述者', aliases: ['旁白君'], appearance: '不该写入' }])
    const list = characters.list({ projectPath: project.path })
    const narrator = list.find((c) => c.isNarrator)
    expect(narrator?.aliases).toContain('叙述者')
    expect(narrator?.aliases).toContain('旁白君')
    expect(narrator?.appearance).toBeNull()
    expect(list.some((c) => c.name === '叙述者')).toBe(false)
    projects.close({ path: project.path })
  })

  it('旁白不能删除', () => {
    const { projects, project, characters } = setup()
    const narrator = characters.list({ projectPath: project.path }).find((c) => c.isNarrator)!
    expect(() => characters.remove({ projectPath: project.path, id: narrator.id })).toThrowError(/旁白/)
    projects.close({ path: project.path })
  })

  it('「旁白使用主角音色」写入并随 list 返回', () => {
    const { projects, project, characters } = setup()
    const r = characters.setNarratorUseLead({ projectPath: project.path, useLead: true })
    expect(r.narratorUseLead).toBe(true)
    expect(characters.list({ projectPath: project.path }).find((c) => c.isNarrator)?.narratorUseLead).toBe(true)
    projects.close({ path: project.path })
  })

  it('旁白台词按别名（叙述者）一并统计', () => {
    const { projects, project, characters } = setup()
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    db.prepare(
      "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'locked', 1)"
    ).run(pid)
    db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker, line) VALUES ('h1','s1',1,5,'a','旁白','很久以后。')").run()
    db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker, line) VALUES ('h2','s1',2,5,'b','叙述者','他走了。')").run()
    applyExtractedCharacters(db, [{ name: '叙述者', aliases: [] }])
    const narrator = characters.list({ projectPath: project.path }).find((c) => c.isNarrator)
    expect(narrator?.stats.segments).toBe(1)
    expect(narrator?.stats.lines).toBe(2)
    projects.close({ path: project.path })
  })
})
