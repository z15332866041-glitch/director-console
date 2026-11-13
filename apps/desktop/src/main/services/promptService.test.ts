import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createPromptService, applyBlacklist } from './promptService'
import { appError } from '@dc/contracts'
import type { LlmRequest, Result } from '@dc/contracts'

const templatesDir = join(process.cwd(), '..', '..', 'templates', 'styles')

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-prompt-'))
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
  const boardLlm = {
    completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
      ok: true,
      data: parse({ shots: [{ sceneIndex: 1, visual: '小明起身', line: '走。', speaker: '小明', size: '中景', camera: '固定', durSec: 5 }], notes: [] })
    })
  }
  await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all' })
  return { root, projects, project }
}

describe('promptService', () => {
  it('lists four styles', async () => {
    const { projects } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const styles = svc.listStyles().map((s) => s.id).sort()
    expect(styles).toEqual(['minimax-h3', 'neutral', 'seedance-2.0', 'seedance-2.5'])
  })

  it('renders segments with timing and shots', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const r = svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    expect(r.segments.length).toBeGreaterThan(0)
    const text = r.segments[0]!.text
    expect(text).toContain('0–5s')
    expect(text).toContain('小明起身')
    expect(text).not.toContain('{{')
    expect(existsSync(r.files[0]!)).toBe(true)
    expect(readFileSync(r.files[0]!, 'utf-8')).toContain('小明')
    projects.close({ path: project.path })
  })

  it('台词按三分类标注：对白开口、旁白/心声画外不开口', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const seg = db.prepare('SELECT id FROM segment ORDER BY no LIMIT 1').get() as { id: string }
    db.prepare("UPDATE shot SET line = '走。', speaker = '小明', line_kind = 'dialogue' WHERE segment_id = ?").run(seg.id)
    const insert = db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, visual, line, speaker, line_kind) VALUES (?, ?, ?, 4, ?, ?, ?, ?)'
    )
    insert.run('k1', seg.id, 2, '便利店招牌', '五年后', '旁白', 'vo')
    insert.run('k2', seg.id, 3, '小明特写', '我不能再等了', '小明', 'inner')
    // 旧数据没有 line_kind：旁白按说话人兜底，心声按文本标记兜底
    insert.run('k3', seg.id, 4, '雨夜街道', '那天的雨很大', '旁白', null)
    insert.run('k4', seg.id, 5, '小红低头', '（心声）他早就变了', '小红', null)

    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const r = svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const text = r.segments[0]!.text

    expect(text).toContain('<d>[Chinese] 走。</d>')
    expect(text).toContain('<d>[Chinese] 五年后</d>')
    expect(text).toContain('<d>[Chinese] 我不能再等了</d>')

    const lineOf = (label: string): string => text.split('\n').find((l) => l.includes(label)) ?? ''
    expect(lineOf('走。')).toMatch(/\(S\d+\)/)
    expect(lineOf('走。')).not.toContain('画外')
    expect(lineOf('五年后')).toContain('画外')
    expect(lineOf('我不能再等了')).toContain('画外')
    // 旁白/心声都不能再写口型幅度
    for (const label of ['五年后', '那天的雨很大', '我不能再等了', '（心声）他早就变了']) {
      expect(lineOf(label)).not.toContain('口型幅度')
    }
    projects.close({ path: project.path })
  })

  it('lists rendered revisions and saves manual edits', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const list = svc.list({ projectPath: project.path })
    expect(list[0]?.rev).toBe(1)
    expect(list[0]?.edited).toBe(false)

    const saved = svc.save({ projectPath: project.path, no: list[0]!.no, text: '手改后的提示词' })
    expect(saved.rev).toBe(2)
    expect(saved.edited).toBe(true)
    const after = svc.list({ projectPath: project.path })
    expect(after[0]?.text).toBe('手改后的提示词')
    expect(readFileSync(join(project.path, '提示词', '段-001.md'), 'utf-8')).toBe('手改后的提示词')
    projects.close({ path: project.path })
  })

  it('rejects empty manual edit', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    expect(() => svc.save({ projectPath: project.path, no: 1, text: '  ' })).toThrowError(/不能为空/)
    projects.close({ path: project.path })
  })

  it('diffs two revisions', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    svc.save({ projectPath: project.path, no: 1, text: '第一行\n新行' })
    const d = svc.diff({ projectPath: project.path, no: 1 })
    expect(d.toRev).toBe(2)
    expect(d.lines.some((l) => l.type === 'add')).toBe(true)
    projects.close({ path: project.path })
  })

  it('rewrites with llm and keeps a revision', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const llm = {
      completeJson: async (): Promise<{ ok: false; error: ReturnType<typeof appError> }> => ({
        ok: false,
        error: appError('run', 'PROVIDER_ERROR', 'unused')
      }),
      complete: async (): Promise<{ ok: true; data: string }> => ({ ok: true, data: '改写后的提示词' })
    }
    const r = await svc.rewrite({ projectPath: project.path, no: 1, instruction: '更克制', llm })
    expect(r.rev).toBe(2)
    expect(r.text).toBe('改写后的提示词')
    projects.close({ path: project.path })
  })

  it('writes a consistency report', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const r = svc.consistency({ projectPath: project.path })
    expect(existsSync(join(project.path, '提示词', '一致性报告.json'))).toBe(true)
    expect(Array.isArray(r.issues)).toBe(true)
    projects.close({ path: project.path })
  })

  it('exports a draft with prompts and timing', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const r = svc.exportDraft({ projectPath: project.path })
    expect(r.segments).toBeGreaterThan(0)
    const text = readFileSync(r.file, 'utf-8')
    expect(text).toContain('# 导演台提示词草稿')
    expect(text).toContain('第 1 段')
    expect(text).toContain('小明')
    projects.close({ path: project.path })
  })

  it('refuses export before render', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    expect(() => svc.exportDraft({ projectPath: project.path })).toThrowError(/先渲染/)
    projects.close({ path: project.path })
  })

  it('rejects unknown style', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    expect(() => svc.render({ projectPath: project.path, styleId: 'nope' })).toThrowError(/找不到模板/)
    projects.close({ path: project.path })
  })

  it('三档只影响动作重写，不再往正文追加规则段', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const simple = svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    expect(simple.segments[0]!.text).not.toContain('【表演档位】')
    expect(svc.list({ projectPath: project.path })[0]!.effectiveLevel).toBe('simple')

    svc.setLevel({ projectPath: project.path, level: 'emotion' })
    expect(svc.list({ projectPath: project.path })[0]!.effectiveLevel).toBe('emotion')

    svc.setLevel({ projectPath: project.path, no: 1, level: 'detailed' })
    expect(svc.list({ projectPath: project.path })[0]!.effectiveLevel).toBe('detailed')

    svc.setLevel({ projectPath: project.path, no: 1, level: null })
    expect(svc.list({ projectPath: project.path })[0]!.effectiveLevel).toBe('emotion')
    projects.close({ path: project.path })
  })

  it('AI 重跑预览只返回改动句，不返回未改动正文', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const before = svc.list({ projectPath: project.path })[0]!
    const after = before.text.replace('小明起身', '小明抬手挡一下')
    expect(after).not.toBe(before.text)
    const llm = {
      completeJson: async (): Promise<{ ok: false; error: ReturnType<typeof appError> }> => ({
        ok: false,
        error: appError('run', 'PROVIDER_ERROR', 'unused')
      }),
      complete: async (): Promise<{ ok: true; data: string }> => ({ ok: true, data: after })
    }
    const preview = await svc.aiRerunPreview({
      projectPath: project.path,
      no: 1,
      issue: '动作太小',
      desired: '动作大一点',
      llm
    })
    expect(preview.promptAfter).toBe(after.trim())
    expect(preview.baseRev).toBe(before.rev)
    expect(preview.changed.length).toBeGreaterThan(0)
    expect(preview.changed.every((l) => l.type !== 'same')).toBe(true)
    expect(preview.changed.some((l) => l.text.includes('抬手挡一下'))).toBe(true)
    // 预览不落库、不产生新版本
    expect(svc.list({ projectPath: project.path })[0]!.rev).toBe(before.rev)
    expect(svc.listFeedback({ projectPath: project.path })).toHaveLength(0)
    projects.close({ path: project.path })
  })

  it('直接重抽不改提示词，但把反馈落库', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const before = svc.list({ projectPath: project.path })[0]!

    const r = svc.commitRerun({
      projectPath: project.path,
      no: 1,
      issue: '动作太小',
      desired: '再大一点',
      shotNo: 1,
      atSec: 2.5,
      accepted: false
    })
    expect(r.rev).toBe(before.rev)
    expect(r.text).toBe(before.text)
    expect(svc.list({ projectPath: project.path })[0]!.rev).toBe(before.rev)

    const db = projects.getDb(project.path)!
    const row = db.prepare('SELECT * FROM rerun_feedback').get() as {
      project_id: string
      segment_no: number
      shot_no: number
      at_sec: number
      genre: string
      prompt_level: string
      issue: string
      desired: string
      prompt_before: string
      prompt_after: string
      diff: string
      accepted: number
      created_at: string
    }
    expect(row.segment_no).toBe(1)
    expect(row.shot_no).toBe(1)
    expect(row.at_sec).toBe(2.5)
    expect(row.genre).toBe('drama')
    expect(row.prompt_level).toBe('simple')
    expect(row.issue).toBe('动作太小')
    expect(row.desired).toBe('再大一点')
    expect(row.prompt_before).toBe(before.text)
    expect(row.prompt_after).toBe(before.text)
    expect(JSON.parse(row.diff)).toEqual([])
    expect(row.accepted).toBe(0)
    expect(row.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    projects.close({ path: project.path })
  })

  it('采纳 AI 修改稿：生成新版本并记录 accepted=1 与改动 diff', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const before = svc.list({ projectPath: project.path })[0]!
    const after = `${before.text}\n- 补一句：收手时手腕先落。`

    const r = svc.commitRerun({
      projectPath: project.path,
      no: 1,
      issue: '动作太小',
      accepted: true,
      text: after,
      baseRev: before.rev
    })
    expect(r.rev).toBe(before.rev + 1)
    expect(svc.list({ projectPath: project.path })[0]!.text).toBe(after)
    expect(readFileSync(join(project.path, '提示词', '段-001.md'), 'utf-8')).toBe(after)

    const db = projects.getDb(project.path)!
    const row = db.prepare('SELECT * FROM rerun_feedback').get() as { accepted: number; diff: string; prompt_after: string }
    expect(row.accepted).toBe(1)
    expect(row.prompt_after).toBe(after)
    const diff = JSON.parse(row.diff) as { type: string; text: string }[]
    expect(diff.every((l) => l.type !== 'same')).toBe(true)
    expect(diff.some((l) => l.type === 'add' && l.text.includes('收手时手腕先落'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('AI 修改删掉台词时拒绝保存', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const before = svc.list({ projectPath: project.path })[0]!
    const after = before.text.replace(/<d>\[Chinese\] 走。<\/d>/, '')
    expect(after).not.toBe(before.text)
    const llm = {
      completeJson: async (): Promise<{ ok: false; error: ReturnType<typeof appError> }> => ({
        ok: false,
        error: appError('run', 'PROVIDER_ERROR', 'unused')
      }),
      complete: async (): Promise<{ ok: true; data: string }> => ({ ok: true, data: after })
    }
    await expect(
      svc.aiRerunPreview({ projectPath: project.path, no: 1, issue: '情绪不对', llm })
    ).rejects.toThrowError(/台词/)
    projects.close({ path: project.path })
  })

  it('档位真实重写动作：三档正文不同，detailed 含动作工序；simple 不调用 LLM', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const visuals = {
      emotion: '小明眼神一紧，鼻翼微张，喉头顿了顿，右手拇指蹭了一下门框',
      detailed: '小明先屈膝沉肩，再把重心前移到左脚，右手先抬到胸前再推门，后脚跟半步跟住'
    }
    const llm = {
      completeJson: async <T,>(req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>> => {
        const text = JSON.stringify(req)
        const visual = text.includes('细致') || text.includes('detailed') ? visuals.detailed : visuals.emotion
        return { ok: true, data: parse({ shots: [{ no: 1, visual }] }) }
      }
    }

    const simple = await svc.renderWithLlm({ projectPath: project.path, styleId: 'minimax-h3' }, () => {
      throw new Error('simple 档不应调用 LLM')
    })
    expect(simple.segments[0]!.text).toContain('小明起身')
    expect(simple.warnings).toEqual([])

    svc.setLevel({ projectPath: project.path, level: 'emotion' })
    const emotion = await svc.renderWithLlm({ projectPath: project.path, styleId: 'minimax-h3' }, () => llm)
    expect(emotion.segments[0]!.text).toContain(visuals.emotion)
    expect(emotion.segments[0]!.text).not.toContain('小明起身')

    svc.setLevel({ projectPath: project.path, level: 'detailed' })
    const detailed = await svc.renderWithLlm({ projectPath: project.path, styleId: 'minimax-h3' }, () => llm)
    expect(detailed.segments[0]!.text).toContain(visuals.detailed)
    expect(detailed.segments[0]!.text).toContain('先')
    expect(detailed.segments[0]!.text).toContain('再')
    expect(detailed.segments[0]!.text).not.toBe(emotion.segments[0]!.text)
    expect(simple.segments[0]!.text).not.toBe(detailed.segments[0]!.text)

    // 重写只进 prompt_rev，不覆盖 shot 表
    const db = projects.getDb(project.path)!
    const shot = db.prepare('SELECT visual FROM shot ORDER BY no LIMIT 1').get() as { visual: string }
    expect(shot.visual).toBe('小明起身')
    const latest = db
      .prepare('SELECT text, created_by FROM prompt_rev ORDER BY rowid DESC LIMIT 1')
      .get() as { text: string; created_by: string }
    expect(latest.text).toContain(visuals.detailed)
    expect(latest.created_by).toBe('template')
    projects.close({ path: project.path })
  })

  it('档位重写 LLM 失败时回退原文并 warning，不中断渲染', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.setLevel({ projectPath: project.path, level: 'detailed' })
    const failing = {
      completeJson: async <T,>(_req: LlmRequest, _parse: (v: unknown) => T): Promise<Result<T>> => ({
        ok: false,
        error: appError('run', 'PROVIDER_ERROR', 'mock 失败')
      })
    }
    const r = await svc.renderWithLlm({ projectPath: project.path, styleId: 'minimax-h3' }, () => failing)
    expect(r.segments[0]!.text).toContain('小明起身')
    expect(r.warnings.join('\n')).toContain('动作重写失败')
    expect(r.warnings.join('\n')).toContain('mock 失败')
    const db = projects.getDb(project.path)!
    expect((db.prepare('SELECT visual FROM shot LIMIT 1').get() as { visual: string }).visual).toBe('小明起身')
    projects.close({ path: project.path })
  })

  it('删除历史版本：保留当前版与其余版本，返回剩余 revs，本地版本 md 一起清理', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    svc.save({ projectPath: project.path, no: 1, text: '第二版正文' })
    svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    expect(svc.list({ projectPath: project.path })[0]!.revs).toEqual([1, 2, 3])

    const versionDir = join(project.path, '提示词', '版本')
    mkdirSync(versionDir, { recursive: true })
    const versionFile = join(versionDir, '段-001.v2.md')
    writeFileSync(versionFile, '第二版正文', 'utf-8')

    const removed = svc.deleteRev({ projectPath: project.path, no: 1, rev: 2 })
    expect(removed.revs).toEqual([1, 3])
    expect(removed.rev).toBe(3)
    expect(svc.list({ projectPath: project.path })[0]!.revs).toEqual([1, 3])
    expect(existsSync(versionFile)).toBe(false)
    const latest = readFileSync(join(project.path, '提示词', '段-001.md'), 'utf-8')
    expect(latest).toBe(removed.text)

    // 不能删当前版本
    expect(() => svc.deleteRev({ projectPath: project.path, no: 1, rev: 3 })).toThrowError(/当前版本/)
    // 不存在的历史版本
    expect(() => svc.deleteRev({ projectPath: project.path, no: 1, rev: 2 })).toThrowError(/找不到 V2/)
    // 不能删到 0 版
    svc.deleteRev({ projectPath: project.path, no: 1, rev: 1 })
    expect(() => svc.deleteRev({ projectPath: project.path, no: 1, rev: 3 })).toThrowError(/不能删到 0 版/)
    projects.close({ path: project.path })
  })
})

describe('minimax-h3 六段式渲染', () => {
  const CONSTRAINT = '画面中没有任何字幕、台词字幕、标题、水印、logo；不新增任何文字元素；场景原有招牌、价签、包装文字保持参考图原样，不特写；对白只出声，不显示字幕。No subtitles, no captions, no on-screen text, no watermark.'

  function prepare(projects: ReturnType<typeof createProjectService>, project: { path: string }) {
    const db = projects.getDb(project.path) as import('node:sqlite').DatabaseSync
    const seg = db.prepare('SELECT id FROM segment ORDER BY no LIMIT 1').get() as { id: string }
    db.prepare(
      "UPDATE shot SET dur_sec = 4, size = '近景', camera = '推', visual = '小明起身', line = '走。', speaker = '小明', line_kind = 'dialogue', sound = '脚步轻响' WHERE segment_id = ? AND no = 1"
    ).run(seg.id)
    const insert = db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    insert.run('s2', seg.id, 2, 3, '近景', '缓慢推近', '像短剧一样转身', '这是短剧台词', '小红', 'dialogue', '纸袋窸窣声')
    insert.run('s3', seg.id, 3, 3, '中景', '正面固定', '小明停在原地', null, null, null, '室内安静')
    return db
  }

  function serviceWithRefs(projects: ReturnType<typeof createProjectService>) {
    return createPromptService({
      getDb: (p) => projects.getDb(p),
      templatesDir,
      referencesFor: () => [
        { order: 1, kind: 'scene', name: '客厅', features: { prompt: '旧布艺沙发、木质茶几与两只泡面碗' } },
        { order: 2, kind: 'character', name: '小明', features: { prompt: '三十岁男性，短寸头，深灰旧夹克' } }
      ],
      audioRefsFor: () => [{ characterName: '小明' }]
    })
  }

  it('第一行就是约束块原文', async () => {
    const { projects, project } = await setup()
    prepare(projects, project)
    const svc = serviceWithRefs(projects)
    const r = svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const firstLine = r.segments[0]!.text.split('\n')[0]!
    expect(firstLine).toBe(CONSTRAINT)
    projects.close({ path: project.path })
  })

  it('六段齐全且顺序正确，含 Picture/Subject/(S1)', async () => {
    const { projects, project } = await setup()
    prepare(projects, project)
    const svc = serviceWithRefs(projects)
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3' }).segments[0]!.text
    const labels = ['subject_definitions:', 'summary:', 'retention_analysis:', 'detailed_description:', 'overall_soundscape:', 'non_diegetic_music: 无。']
    let last = -1
    for (const label of labels) {
      const at = text.indexOf(label)
      expect(at, `缺少段 ${label}`).toBeGreaterThan(-1)
      expect(at, `段顺序错 ${label}`).toBeGreaterThan(last)
      last = at
    }
    expect(text).toContain('<Picture 1>')
    expect(text).toContain('<Picture 2>')
    expect(text).toContain('<Subject 1>')
    expect(text).toContain('(S1)')
    projects.close({ path: project.path })
  })

  it('第 2 镜起有硬切时间码，含三件套与固定镜', async () => {
    const { projects, project } = await setup()
    prepare(projects, project)
    const svc = serviceWithRefs(projects)
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3' }).segments[0]!.text
    const shotLines = text.split('\n').filter((l) => l.includes('[Shot '))
    expect(shotLines).toHaveLength(3)
    expect(shotLines[1]!.startsWith('At 00:04.000 硬切 [Shot 2]')).toBe(true)
    expect(shotLines[2]!.startsWith('At 00:07.000 硬切 [Shot 3]')).toBe(true)
    expect(text).toContain('with medium amplitude at medium speed')
    expect(text).toContain('fixed camera')
    projects.close({ path: project.path })
  })

  it('黑名单替换 visual 里的「短剧」，但不动 <d> 台词', async () => {
    const { projects, project } = await setup()
    prepare(projects, project)
    const svc = serviceWithRefs(projects)
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3' }).segments[0]!.text
    // 台词原文保留
    expect(text).toContain('<d>[Chinese] 这是短剧台词</d>')
    // visual 中的「短剧」被替换
    expect(text).not.toContain('像短剧一样转身')
    expect(text).toContain('像写实质感一样转身')
    projects.close({ path: project.path })
  })

  it('applyBlacklist 覆盖四个词且跳过台词', () => {
    expect(applyBlacklist('电影 电视剧 短剧 预告片')).toBe('写实质感 写实质感 写实质感 写实质感')
    expect(applyBlacklist('<d>[Chinese] 这是短剧</d> 短剧画面')).toBe('<d>[Chinese] 这是短剧</d> 写实质感画面')
  })
})
