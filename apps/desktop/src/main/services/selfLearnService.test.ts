import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { LlmRequest } from '@dc/contracts'
import { createProjectService } from './projectService'
import { createPromptService } from './promptService'
import { createSelfLearnService, extractFrameArgs, frameTimes, parseSelfLearnReview } from './selfLearnService'
import type { SpawnChildLike, SpawnLike } from './selfLearnService'
import { saveLessons } from './selfLearnLessons'

const templatesDir = join(process.cwd(), '..', '..', 'templates', 'styles')
const SEGMENT_SQL = `INSERT INTO segment
  (id, project_id, no, requested_sec, frames, actual_sec, lead_in_sec, tail_out_sec, content_sec, status, current_version)
  VALUES ('s1', (SELECT id FROM project LIMIT 1), 1, 15, 362, 15.08, 0.5, 0.5, 14.08, 'pending', 0)`

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-selflearn-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  db.prepare(SEGMENT_SQL).run()
  const prompt = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
  const service = createSelfLearnService({ getDb: (p) => projects.getDb(p), prompt })
  return { root, projects, project, db, prompt, service }
}

const REVIEW_JSON = JSON.stringify({
  summary: '场景被当成了人物，画面多出一个人',
  suggestions: [
    {
      type: 'prompt',
      title: '重写参考图职责',
      problem: '@图片1 场景被当成人物 A',
      fix: '场景图只提供环境，人物只来自 @图片2',
      revisedPrompt: '【修订版】@图片1 为环境底图；@图片2 为人物小明。'
    },
    { type: 'rule', title: '参考图职责写死', problem: '职责含糊', fix: '每次写提示词必须逐张写清参考图职责' },
    { type: 'reference', title: '补 45° 视图', problem: '只有正面', fix: '到资产页补一张 45° 人物图' },
    { type: 'params', title: '时长偏短', problem: '5s 装不下两个动作', fix: '建议 8s，但不自动改' }
  ]
})

function fakeSpawn(calls: { command: string; args: string[] }[], onCreate?: (out: string) => void): SpawnLike {
  return (command, args) => {
    calls.push({ command, args })
    const out = args[args.length - 1]
    if (out && out.endsWith('.png')) {
      writeFileSync(out, 'png')
      onCreate?.(out)
    }
    const listeners: Record<string, ((...a: unknown[]) => void)[]> = {}
    const on = (event: string, listener: (...a: unknown[]) => void): unknown => {
      const list = listeners[event] ?? []
      list.push(listener)
      listeners[event] = list
      if (event === 'close') setTimeout(() => list.forEach((fn) => fn(0)), 0)
      return undefined
    }
    const child: SpawnChildLike = {
      stdout: { on: () => undefined },
      stderr: { on: () => undefined },
      on: on as unknown as SpawnChildLike['on']
    }
    return child
  }
}

describe('selfLearnService', () => {
  it('默认关闭，开关持久化到项目设置', () => {
    const { projects, project, service } = setup()
    expect(service.getState({ projectPath: project.path })).toEqual({ enabled: false, lessons: [] })
    expect(service.setEnabled({ projectPath: project.path, enabled: true }).enabled).toBe(true)
    // 新实例读同一个项目库，确认不是内存态
    const again = createSelfLearnService({ getDb: (p) => projects.getDb(p) })
    expect(again.getState({ projectPath: project.path }).enabled).toBe(true)
    expect(again.setEnabled({ projectPath: project.path, enabled: false }).enabled).toBe(false)
    expect(again.getState({ projectPath: project.path }).enabled).toBe(false)
    projects.close({ path: project.path })
  })

  it('关闭时拒绝复盘', async () => {
    const { projects, project, service } = setup()
    await expect(
      service.review({
        projectPath: project.path,
        segmentNo: 1,
        videoPath: '生成/段01/v1.mp4',
        prompt: '提示词',
        analyze: async () => ({ ok: true, content: REVIEW_JSON })
      })
    ).rejects.toThrowError(/未开启/)
    projects.close({ path: project.path })
  })

  it('按 10/30/50/70/90% 抽 5 帧并落复盘.json', async () => {
    const { projects, project, service } = setup()
    service.setEnabled({ projectPath: project.path, enabled: true })
    const videoRel = '生成/段01/v1.mp4'
    mkdirSync(join(project.path, '生成', '段01'), { recursive: true })
    writeFileSync(join(project.path, videoRel), 'fake-video')
    const calls: { command: string; args: string[] }[] = []
    const svc = createSelfLearnService({
      getDb: (p) => projects.getDb(p),
      spawn: fakeSpawn(calls),
      ffmpegPath: 'C:/ffmpeg/bin/ffmpeg.exe'
    })
    const r = await svc.review({
      projectPath: project.path,
      segmentNo: 1,
      videoPath: videoRel,
      prompt: '提示词',
      durationSec: 5,
      analyze: async () => ({ ok: true, content: REVIEW_JSON })
    })
    expect(r.frames).toHaveLength(5)
    expect(r.frames[0]).toBe('质检/自学习/段01/帧-10.png')
    expect(calls).toHaveLength(5)
    expect(calls[0]!.command).toBe('C:/ffmpeg/bin/ffmpeg.exe')
    // 5s 的 10% = 0.500s，30% = 1.500s
    expect(calls[0]!.args.slice(0, 8)).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-ss',
      '0.500',
      '-i',
      join(project.path, videoRel),
      '-frames:v'
    ])
    expect(calls[1]!.args[4]).toBe('1.500')
    expect(existsSync(join(project.path, '质检', '自学习', '段01', '复盘.json'))).toBe(true)
    expect(r.suggestions.map((s) => s.type)).toEqual(['prompt', 'rule', 'reference', 'params'])
    expect(r.summary).toContain('场景')
    projects.close({ path: project.path })
  })

  it('解析 VLM JSON 并拒绝坏 JSON / 缺 suggestions', () => {
    const parsed = parseSelfLearnReview(
      '```json\n{"summary":"一句话","suggestions":[{"type":"rule","title":"t","problem":"p","fix":"f","revisedPrompt":"不生效"}]}\n```'
    )
    expect(parsed.summary).toBe('一句话')
    expect(parsed.suggestions).toHaveLength(1)
    // 只有 prompt 类型才保留 revisedPrompt
    expect(parsed.suggestions[0]!.revisedPrompt).toBeUndefined()
    expect(() => parseSelfLearnReview('这不是 JSON')).toThrowError(/有效 JSON/)
    expect(() => parseSelfLearnReview('{"summary":"只有总结"}')).toThrowError(/suggestions/)
    expect(parseSelfLearnReview('{"summary":"s","suggestions":[{"type":"unknown","title":"x"}]}').suggestions).toHaveLength(0)
  })

  it('apply 只应用勾选项：prompt 存新版本、rule 去重累积、未勾选不落库', () => {
    const { projects, project, db, prompt, service } = setup()
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES ('p1','s1',1,'旧提示词','director-console','minimax-h3','1','manual')"
    ).run()
    saveLessons(db, ['旧经验：人物只出现一次'])
    const suggestions = JSON.parse(REVIEW_JSON).suggestions as {
      id: string
      type: 'prompt' | 'rule' | 'reference' | 'params'
      title: string
      problem: string
      fix: string
      revisedPrompt?: string
    }[]
    const withIds = suggestions.map((s, i) => ({ ...s, id: `sg-${i + 1}` }))
    const r = service.apply({
      projectPath: project.path,
      segmentNo: 1,
      suggestions: withIds,
      // 只勾 prompt 与 rule；reference / params 未勾
      selectedIds: ['sg-1', 'sg-2'],
      savePrompt: true
    })
    expect(r.newRev).toBe(2)
    expect(r.lessons).toEqual(['旧经验：人物只出现一次', '每次写提示词必须逐张写清参考图职责'])
    expect(r.applied.map((a) => a.type)).toEqual(['prompt', 'rule'])
    // 旧版保留
    const revs = db.prepare('SELECT rev, text FROM prompt_rev ORDER BY rev').all() as { rev: number; text: string }[]
    expect(revs.map((x) => x.rev)).toEqual([1, 2])
    expect(revs[1]!.text).toContain('修订版')
    expect(prompt.list({ projectPath: project.path })[0]!.rev).toBe(2)
    // 未勾选的 reference/params 不落人工提示、不记账
    expect(existsSync(join(project.path, '质检', '自学习', '段01', '人工提示.json'))).toBe(false)
    const record = JSON.parse(
      readFileSync(join(project.path, '质检', '自学习', '段01', '应用记录.json'), 'utf-8')
    ) as { applied: { type: string }[] }[]
    expect(record[0]!.applied.map((a) => a.type)).toEqual(['prompt', 'rule'])
    projects.close({ path: project.path })
  })

  it('rule 去重：重复应用同一经验不新增；未勾选任何项不写库', () => {
    const { projects, project, db, service } = setup()
    const suggestions = [
      { id: 'sg-1', type: 'rule' as const, title: '职责', problem: '', fix: '逐张写清参考图职责' },
      { id: 'sg-2', type: 'reference' as const, title: '补图', problem: '', fix: '补 45°' }
    ]
    const first = service.apply({
      projectPath: project.path,
      segmentNo: 1,
      suggestions,
      selectedIds: ['sg-1'],
      savePrompt: true
    })
    expect(first.lessons).toEqual(['逐张写清参考图职责'])
    const second = service.apply({
      projectPath: project.path,
      segmentNo: 1,
      suggestions,
      selectedIds: ['sg-1'],
      savePrompt: true
    })
    expect(second.lessons).toEqual(['逐张写清参考图职责'])
    expect(second.applied[0]!.detail).toContain('重复')
    const none = service.apply({
      projectPath: project.path,
      segmentNo: 1,
      suggestions,
      selectedIds: [],
      savePrompt: true
    })
    expect(none.applied).toEqual([])
    expect(none.recordFile).toBeNull()
    expect(db.prepare("SELECT COUNT(*) AS n FROM setting WHERE key = 'selfLearn.lessons'").get()).toEqual({ n: 1 })
    // 人工提示只在选中 reference 时才写
    expect(existsSync(join(project.path, '质检', '自学习', '段01', '人工提示.json'))).toBe(false)
    const ref = service.apply({
      projectPath: project.path,
      segmentNo: 1,
      suggestions,
      selectedIds: ['sg-2'],
      savePrompt: true
    })
    expect(ref.manualNotes).toHaveLength(1)
    expect(existsSync(join(project.path, '质检', '自学习', '段01', '人工提示.json'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('lessons 注入提示词改写 system', async () => {
    const { projects, project, db, prompt } = setup()
    db.prepare(
      "INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES ('p1','s1',1,'镜1 中景：小明起身（开口）：走。','director-console','minimax-h3','1','manual')"
    ).run()
    saveLessons(db, ['参考图职责必须逐张写清'])
    let captured: LlmRequest | undefined
    const llm = {
      complete: async (req: LlmRequest) => {
        captured = req
        return { ok: true as const, data: '改写后的提示词' }
      },
      completeJson: async <T,>(_req: LlmRequest, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({ shots: [] })
      })
    }
    await prompt.rewrite({ projectPath: project.path, no: 1, instruction: '更紧凑', llm })
    expect(captured?.system).toContain('本项目已确认的优化经验（必须遵守）')
    expect(captured?.system).toContain('- 参考图职责必须逐张写清')
    projects.close({ path: project.path })
  })

  it('lessons 注入按档位渲染的动作重写 system', async () => {
    const { projects, project, db, prompt } = setup()
    db.prepare("UPDATE segment SET prompt_level = 'emotion' WHERE id = 's1'").run()
    db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker) VALUES ('h1','s1',1,5,'小明起身','小明')").run()
    saveLessons(db, ['不得新增参考图外的人'])
    let captured: LlmRequest | undefined
    const llm = {
      completeJson: async <T,>(req: LlmRequest, parse: (v: unknown) => T) => {
        captured = req
        return { ok: true as const, data: parse({ shots: [{ no: 1, visual: '小明缓缓起身' }] }) }
      }
    }
    const r = await prompt.renderWithLlm(
      { projectPath: project.path, styleId: 'minimax-h3', no: 1 },
      () => llm
    )
    expect(r.segments).toHaveLength(1)
    expect(captured?.system).toContain('本项目已确认的优化经验（必须遵守）')
    expect(captured?.system).toContain('- 不得新增参考图外的人')
    projects.close({ path: project.path })
  })

  it('抽帧参数：-ss 在 -i 前，单帧输出 png', () => {
    expect(frameTimes(5).map((f) => f.atSec)).toEqual([0.5, 1.5, 2.5, 3.5, 4.5])
    const args = extractFrameArgs('in.mp4', 1.5, 'out.png')
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('-i'))
    expect(args.slice(args.indexOf('-frames:v'), args.indexOf('-frames:v') + 2)).toEqual(['-frames:v', '1'])
    expect(args[args.length - 1]).toBe('out.png')
  })
})
