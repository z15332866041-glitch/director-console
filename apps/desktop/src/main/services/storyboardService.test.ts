import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import type { ShotDraft } from '@dc/contracts'

function shot(n: number, durSec: number) {
  return { sceneIndex: 1, visual: `镜头${n}`, durSec }
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-board-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const src = join(root, 'a.txt')
  writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
  const script = createScriptService({ getDb: (p) => projects.getDb(p) })
  await script.importScript({ projectPath: project.path, sourcePath: src })
  const exLlm = {
    completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
      ok: true,
      data: parse({
        docType: 'prose',
        characters: [{ name: '小明' }],
        scenes: [{ name: '客厅' }],
        dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '小明', text: '走。' }],
        suggestions: []
      })
    })
  }
  await script.extract({ projectPath: project.path, llm: exLlm })
  const board = createStoryboardService({ getDb: (p) => projects.getDb(p) })
  return { root, projects, project, board }
}

describe('storyboardService', () => {
  it('generates segments and shots', async () => {
    const { projects, project, board } = await setup()
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({ shots: [shot(1, 5), shot(2, 4), shot(3, 6)], notes: ['注意客厅光线'] })
      })
    }
    const r = await board.generate({ projectPath: project.path, llm, mode: 'all' })
    expect(r.shots).toBe(3)
    expect(r.segments).toBeGreaterThanOrEqual(1)
    const db = projects.getDb(project.path)!
    const segs = db.prepare('SELECT no, content_sec, scene FROM segment ORDER BY no').all() as {
      no: number
      content_sec: number
      scene: string | null
    }[]
    expect(segs.length).toBe(r.segments)
    expect(segs.every((g) => g.scene === '客厅')).toBe(true)
    const rows = db
      .prepare('SELECT s.dur_sec FROM shot s JOIN segment g ON g.id = s.segment_id ORDER BY g.no, s.no')
      .all() as { dur_sec: number }[]
    expect(rows.map((x) => x.dur_sec)).toEqual([5, 4, 6])
    expect(existsSync(join(project.path, '剧本', '分镜.json'))).toBe(true)
    expect(readFileSync(join(project.path, '剧本', '分镜.json'), 'utf-8')).toContain('镜头1')
    projects.close({ path: project.path })
  })

  it('reads and saves edited shots', async () => {
    const { projects, project, board } = await setup()
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({ shots: [shot(1, 5), shot(2, 4)], notes: [] })
      })
    }
    await board.generate({ projectPath: project.path, llm, mode: 'all' })
    const view = board.get({ projectPath: project.path })
    expect(view.segments.flatMap((s) => s.shots)).toHaveLength(2)
    const shots: ShotDraft[] = [
      { sceneIndex: 1, visual: '改过的镜头', durSec: 6 },
      { sceneIndex: 1, visual: '第二镜', durSec: 3 }
    ]
    const r = board.save({ projectPath: project.path, shots })
    expect(r.shots).toBe(2)
    const after = board.get({ projectPath: project.path })
    expect(after.segments[0]?.shots[0]?.visual).toBe('改过的镜头')
    projects.close({ path: project.path })
  })

  it('validates a generated board', async () => {
    const { projects, project, board } = await setup()
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({ shots: [shot(1, 5), shot(2, 4)], notes: [] })
      })
    }
    await board.generate({ projectPath: project.path, llm, mode: 'all' })
    const v = board.validate({ projectPath: project.path })
    expect(v.errors).toBe(0)
    expect(existsSync(join(project.path, '剧本', '校验报告.json'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('flags empty board', async () => {
    const { projects, project, board } = await setup()
    const v = board.validate({ projectPath: project.path })
    expect(v.errors).toBeGreaterThan(0)
    projects.close({ path: project.path })
  })

  it('locks a valid board and blocks edits', async () => {
    const { projects, project, board } = await setup()
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({ shots: [shot(1, 5), shot(2, 4)], notes: [] })
      })
    }
    await board.generate({ projectPath: project.path, llm, mode: 'all' })
    const r = board.lock({ projectPath: project.path })
    expect(r.version).toBe(1)
    expect(existsSync(join(project.path, '剧本', '分镜.v1.json'))).toBe(true)
    const view = board.get({ projectPath: project.path })
    expect(view.segments.every((g) => g.status === 'locked')).toBe(true)
    expect(() => board.save({ projectPath: project.path, shots: [shot(1, 3)] })).toThrowError(/已锁版/)
    projects.close({ path: project.path })
  })

  it('refuses to lock when errors exist', async () => {
    const { projects, project, board } = await setup()
    expect(() => board.lock({ projectPath: project.path })).toThrowError(/error/)
    projects.close({ path: project.path })
  })

  it('rejects shots longer than the window', async () => {
    const { projects, project, board } = await setup()
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({ shots: [shot(1, 14.5)], notes: [] })
      })
    }
    await expect(board.generate({ projectPath: project.path, llm, mode: 'all' })).rejects.toThrowError(/超过/)
    projects.close({ path: project.path })
  })

  it('batch filters by scene range', async () => {
    const { projects, project, board } = await setup()
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({ shots: [{ ...shot(1, 3), sceneIndex: 1 }, { ...shot(2, 3), sceneIndex: 2 }], notes: [] })
      })
    }
    const r = await board.generate({ projectPath: project.path, llm, mode: 'batch', sceneFrom: 1, sceneTo: 1 })
    expect(r.shots).toBe(1)
    projects.close({ path: project.path })
  })

  it('sceneIndex 缺失时借用相邻镜头场景', async () => {
    const { projects, project, board } = await setup()
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({
          shots: [
            { sceneIndex: 0, visual: '第一镜', durSec: 3 },
            { sceneIndex: 1, visual: '第二镜', durSec: 3 }
          ],
          notes: []
        })
      })
    }
    await board.generate({ projectPath: project.path, llm, mode: 'all' })
    const db = projects.getDb(project.path)!
    const segs = db.prepare('SELECT scene FROM segment ORDER BY no').all() as { scene: string | null }[]
    expect(segs.every((s) => s.scene === '客厅')).toBe(true)
    projects.close({ path: project.path })
  })

  it('整段无法确认场景时落「待确认场景」并给出提示', async () => {
    const { projects, project, board } = await setup()
    const db = projects.getDb(project.path)!
    const row = db.prepare('SELECT id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as {
      id: string
      structured: string
    }
    const doc = JSON.parse(row.structured) as { extraction?: { scenes?: unknown[] } }
    if (doc.extraction) doc.extraction.scenes = []
    db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(doc), row.id)
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({ shots: [{ sceneIndex: 99, visual: '镜头', durSec: 5 }], notes: [] })
      })
    }
    const r = await board.generate({ projectPath: project.path, llm, mode: 'all' })
    const segs = db.prepare('SELECT scene FROM segment ORDER BY no').all() as { scene: string | null }[]
    expect(segs[0]?.scene).toBe('待确认场景')
    expect(r.notes.some((n) => n.includes('待确认场景'))).toBe(true)
    const view = board.get({ projectPath: project.path })
    expect(view.segments[0]?.scene).toBe('待确认场景')
    projects.close({ path: project.path })
  })

  it('生成后用 LLM 一次性评估文戏/武戏并落库', async () => {
    const { projects, project, board } = await setup()
    let genreCalls = 0
    const llm = {
      completeJson: async <T,>(req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => {
        const system = (req as { system?: string }).system ?? ''
        if (system.includes('剧情类型')) {
          genreCalls++
          return { ok: true, data: parse({ genres: [{ no: 1, genre: 'action' }, { no: 2, genre: 'drama' }] }) }
        }
        return {
          ok: true,
          data: parse({
            shots: [
              { ...shot(1, 5), visual: '两人近身扭打，拳头砸向对方肩膀' },
              { ...shot(2, 6), visual: '走廊里停下说话' }
            ],
            notes: []
          })
        }
      }
    }
    const r = await board.generate({ projectPath: project.path, llm, mode: 'all' })
    expect(genreCalls).toBe(1)
    expect(r.notes.some((n) => n.includes('剧情类型已评估'))).toBe(true)

    const db = projects.getDb(project.path)!
    const segs = db.prepare('SELECT no, genre FROM segment ORDER BY no').all() as { no: number; genre: string }[]
    expect(segs.length).toBeGreaterThan(0)
    expect(segs[0]!.genre).toBe('action')
    const view = board.get({ projectPath: project.path })
    expect(view.segments[0]!.genre).toBe('action')
    const snapshot = JSON.parse(readFileSync(join(project.path, '剧本', '分镜.json'), 'utf-8')) as {
      segments: { no: number; genre?: string }[]
    }
    expect(snapshot.segments[0]!.genre).toBe('action')
    projects.close({ path: project.path })
  })
})
