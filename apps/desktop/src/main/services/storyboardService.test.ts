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
        data: parse({ shots: [shot(1, 14.8)], notes: [] })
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

  it('生成分镜时透传原剧本正文，且 12.3s 信息流剧本收紧在 1 段内不拆两段', async () => {
    const { projects, project, board } = await setup()
    const db = projects.getDb(project.path)!
    const row = db.prepare('SELECT id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as {
      id: string
      structured: string
    }
    const doc = JSON.parse(row.structured) as {
      raw: string
      extraction?: { paceMode?: string }
    }
    doc.raw = '总时长 **12.30 秒**｜共 **3 个镜头**、**2 次硬切**\n### 镜头 1：00:00.00 - 00:05.33\n家人们，天塌了！'
    if (doc.extraction) doc.extraction.paceMode = 'infoflow'
    db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(doc), row.id)

    let sawScriptText = false
    const llm = {
      completeJson: async <T,>(req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => {
        const r = req as { system?: string; messages?: { content: string }[] }
        if ((r.system ?? '').includes('剧情类型')) {
          return { ok: true, data: parse({ genres: [{ no: 1, genre: 'drama' }] }) }
        }
        const userMsg = r.messages?.[0]?.content ?? ''
        if (userMsg.includes('scriptText') && userMsg.includes('12.30 秒')) sawScriptText = true
        // 模拟 LLM 略微高估到 15.6s，兜底应自动收紧进 1 段而不拆成 2 段
        return {
          ok: true,
          data: parse({
            shots: [
              { ...shot(1, 6.2), line: '家人们，天塌了！瑞康联合维维豆奶粉，在抖音做活动！' },
              { ...shot(2, 4.8), line: '原价19的无糖豆奶粉，现在只要10块一大包！' },
              { ...shot(1, 4.6), line: '在泽州路市交通局旁边，快来抢购吧！' }
            ],
            notes: []
          })
        }
      }
    }
    const out = await board.generate({ projectPath: project.path, llm, mode: 'all' })
    expect(sawScriptText).toBe(true)
    expect(out.segments).toBe(1)
    expect(out.shots).toBe(3)
    expect(out.totalSec).toBeLessThanOrEqual(14.58)

    // 已有 prompt_rev 后再次重出分镜不应触发 FOREIGN KEY constraint failed
    const segRow = db.prepare('SELECT id FROM segment ORDER BY no LIMIT 1').get() as { id: string }
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, created_by) VALUES ('pr-fk', ?, 1, '旧提示词', 'dc', 'minimax-h3', 'template')"
    ).run(segRow.id)
    const regen = await board.generate({ projectPath: project.path, llm, mode: 'all' })
    expect(regen.segments).toBe(1)
    projects.close({ path: project.path })
  })

  it('短剧 60s 档首轮超时与内心戏堆叠时，自动触发精剪压缩并持久化档位', async () => {
    const { projects, project, board } = await setup()
    let compressCalls = 0
    let saw60sRule = false
    const llm = {
      completeJson: async <T,>(req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => {
        const r = req as { system?: string }
        const sys = r.system ?? ''
        if (sys.includes('剧情类型')) {
          return { ok: true, data: parse({ genres: [{ no: 1, genre: 'drama' }] }) }
        }
        if (sys.includes('精剪导演')) {
          compressCalls++
          // 模拟精剪压缩后回到 60s 预算内且只保留 1 镜核心内心戏
          return {
            ok: true,
            data: parse({
              shots: [
                { sceneIndex: 1, size: '近景', camera: '快速推近', visual: '推门撞见对峙', line: '你敢骗我？', speaker: '小明', kind: 'dialogue', durSec: 4 },
                { sceneIndex: 1, size: '特写', camera: '缓推', visual: '眼神骤冷攥拳', line: '这局我反杀了。', speaker: '小明', kind: 'inner', durSec: 3 },
                { sceneIndex: 1, size: '中景', camera: '跟拍', visual: '甩出证据拍在桌上', line: '明天全城都知道！', speaker: '小明', kind: 'dialogue', durSec: 5 }
              ],
              notes: ['删去 18 镜单人站桩内心戏，保留核心对峙与反转钩子']
            })
          }
        }
        if (sys.includes('60秒一集') && sys.includes('只保留核心内心戏')) saw60sRule = true
        // 模拟首轮 LLM 仍失控产出 20 镜 × 5s = 100s 且满屏内心戏
        const bloated = Array.from({ length: 20 }, (_, i) => ({
          sceneIndex: 1,
          size: '中景',
          camera: '固定',
          visual: `主角站在原地想心事 ${i + 1}`,
          line: `我心里觉得这样不太好第${i + 1}句`,
          speaker: '小明',
          kind: 'inner' as const,
          durSec: 5
        }))
        return { ok: true, data: parse({ shots: bloated, notes: ['初版'] }) }
      }
    }
    const out = await board.generate({ projectPath: project.path, llm, mode: 'all', durationPreset: '60s' })
    expect(saw60sRule).toBe(true)
    expect(compressCalls).toBe(1)
    expect(out.shots).toBe(3)
    expect(out.totalSec).toBe(12)
    expect(out.notes.some((n) => n.includes('自动精剪压缩'))).toBe(true)

    // 校验：精炼后的短剧分镜不报 DIALOGUE_MISSING warn，而是 info
    const checked = board.validate({ projectPath: project.path })
    expect(checked.errors).toBe(0)
    expect(checked.issues.some((i) => i.code === 'DIALOGUE_MISSING')).toBe(false)
    expect(checked.issues.some((i) => i.code === 'DIALOGUE_TRIMMED' && i.level === 'info')).toBe(true)
    projects.close({ path: project.path })
  })

  it('不向分镜模型透传 voicePreview，且单镜注水拉长时自动触发精剪压缩', async () => {
    const { projects, project, board } = await setup()
    const db = projects.getDb(project.path)!
    const row = db.prepare('SELECT id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as {
      id: string
      structured: string
    }
    const doc = JSON.parse(row.structured) as {
      extraction?: { characters?: { name: string; voicePreview?: string; voicePrompt?: string }[] }
    }
    if (doc.extraction?.characters?.[0]) {
      doc.extraction.characters[0].voicePreview = '上个月我把第六本存折存满，锦华路的房子也看过了。'
      doc.extraction.characters[0].voicePrompt = '中低音测试描述'
    }
    db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(doc), row.id)

    let leakedVoicePreview = false
    let compressCalls = 0
    const llm = {
      completeJson: async <T,>(req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => {
        const r = req as { system?: string; messages?: { content: string }[] }
        const sys = r.system ?? ''
        const msg = r.messages?.[0]?.content ?? ''
        if (msg.includes('第六本存折') || msg.includes('voicePreview')) leakedVoicePreview = true
        if (sys.includes('剧情类型')) {
          return { ok: true, data: parse({ genres: [{ no: 1, genre: 'drama' }] }) }
        }
        if (sys.includes('精剪导演')) {
          compressCalls++
          return {
            ok: true,
            data: parse({
              shots: [
                { sceneIndex: 1, size: '全景', camera: '跟拍', visual: '推门进入大厅', line: '欢迎光临。', speaker: '小明', kind: 'dialogue', durSec: 2.5 },
                { sceneIndex: 1, size: '中景', camera: '快速推近', visual: '递上奶茶', line: '您可算来了！', speaker: '小明', kind: 'dialogue', durSec: 3.5 },
                { sceneIndex: 1, size: '近景', camera: '缓推', visual: '抬眼反问', line: '纯板楼？', speaker: '小明', kind: 'dialogue', durSec: 2.5 }
              ],
              notes: ['压紧了 3 个注水长镜头']
            })
          }
        }
        // 即使总时长 30s 未超 180s，但 3 镜都是 10s 注水短句，也应自动压缩
        return {
          ok: true,
          data: parse({
            shots: [
              { sceneIndex: 1, size: '全景', camera: '跟拍', visual: '推门进入大厅', line: '欢迎光临。', speaker: '小明', kind: 'dialogue', durSec: 10 },
              { sceneIndex: 1, size: '中景', camera: '快速推近', visual: '递上奶茶', line: '您可算来了！', speaker: '小明', kind: 'dialogue', durSec: 10 },
              { sceneIndex: 1, size: '近景', camera: '缓推', visual: '抬眼反问', line: '纯板楼？', speaker: '小明', kind: 'dialogue', durSec: 10 }
            ],
            notes: []
          })
        }
      }
    }
    const out = await board.generate({ projectPath: project.path, llm, mode: 'all', durationPreset: '120_180s' })
    expect(leakedVoicePreview).toBe(false)
    expect(compressCalls).toBe(1)
    expect(out.totalSec).toBe(8.5)
    projects.close({ path: project.path })
  })
})
