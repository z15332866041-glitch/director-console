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
  it('lists five styles including minimax-h3-infoflow', async () => {
    const { projects } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const styles = svc.listStyles().map((s) => s.id).sort()
    expect(styles).toEqual(['minimax-h3', 'minimax-h3-infoflow', 'neutral', 'seedance-2.0', 'seedance-2.5'])
  })

  it('renders segments with timing and shots', async () => {
    const { projects, project } = await setup()
    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    const r = svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    expect(r.segments.length).toBeGreaterThan(0)
    const text = r.segments[0]!.text
    expect(text).toContain('0-5s')
    expect(text).toContain('小明起身')
    expect(text).not.toContain('{{')
    expect(existsSync(r.files[0]!)).toBe(true)
    expect(readFileSync(r.files[0]!, 'utf-8')).toContain('小明')
    projects.close({ path: project.path })
  })

  it('台词按三分类处理（终极版）：对白写进视频 <d>，旁白与心声只出纯画面并抽离至 ttsLines', async () => {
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

    // 只有开口对白留在视频提示词的 <d> 里
    expect(text).toContain('<d>[Chinese] 走。</d>')
    for (const offText of ['五年后', '我不能再等了', '那天的雨很大', '（心声）他早就变了']) {
      expect(text).not.toContain(offText)
    }
    const lineOf = (label: string): string => text.split('\n').find((l) => l.includes(label)) ?? ''
    expect(lineOf('走。')).toMatch(/\(S\d+\)/)
    expect(lineOf('走。')).not.toContain('画外')

    // 4 条旁白/心声全部按镜号与起止时间码抽离到 ttsLines 供后期 TTS 配音
    const listed = svc.list({ projectPath: project.path })[0]!
    expect(listed.ttsLines.map((x) => ({ shotNo: x.shotNo, kind: x.kind, text: x.text }))).toEqual([
      { shotNo: 2, kind: 'vo', text: '五年后' },
      { shotNo: 3, kind: 'inner', text: '我不能再等了' },
      { shotNo: 4, kind: 'vo', text: '那天的雨很大' },
      { shotNo: 5, kind: 'inner', text: '（心声）他早就变了' }
    ])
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

    const simpleInfoflow = await svc.renderWithLlm({ projectPath: project.path, styleId: 'minimax-h3-infoflow' }, () => {
      throw new Error('simple 档不应调用 LLM')
    })
    expect(simpleInfoflow.segments[0]!.text).toContain('小明起身')
    expect(simpleInfoflow.warnings).toEqual([])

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
    expect(simpleInfoflow.segments[0]!.text).not.toBe(detailed.segments[0]!.text)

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
    expect(r.warnings.join('\n')).toContain('英文骨架转换失败')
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

  it('第一行直接进入 subject_definitions，不含反向触发字幕词', async () => {
    const { projects, project } = await setup()
    prepare(projects, project)
    const svc = serviceWithRefs(projects)
    const r = svc.render({ projectPath: project.path, styleId: 'minimax-h3' })
    const text = r.segments[0]!.text
    expect(text.split('\n')[0]).toBe('subject_definitions:')
    expect(text).not.toContain('No subtitles')
    expect(text).not.toContain('台词字幕')
    expect(text).not.toContain('3镜2切')
    expect(text).not.toContain('平静说')
    projects.close({ path: project.path })
  })

  it('六段齐全且顺序正确，含 Picture/Subject/(S1)', async () => {
    const { projects, project } = await setup()
    prepare(projects, project)
    const svc = serviceWithRefs(projects)
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3' }).segments[0]!.text
    const labels = ['subject_definitions:', 'summary:', 'retention_analysis:', 'detailed_description:', 'overall_soundscape:', 'non_diegetic_music: N/A']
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

  it('第 2 镜起有英文硬切时间码，含 Raw on-location footage 头部与固定镜', async () => {
    const { projects, project } = await setup()
    prepare(projects, project)
    const svc = serviceWithRefs(projects)
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3' }).segments[0]!.text
    const detailed = text.slice(text.indexOf('detailed_description:'))
    const shotLines = detailed.split('\n').filter((l) => /^(\[Shot |At \d)/.test(l))
    expect(shotLines).toHaveLength(3)
    expect(shotLines[1]!.startsWith('At 00:04.000 hard cut to [Shot 2]')).toBe(true)
    expect(shotLines[2]!.startsWith('At 00:07.000 hard cut to [Shot 3]')).toBe(true)
    expect(detailed).toContain('Raw on-location footage, 24fps, natural light, hard cuts.')
    expect(detailed).toContain('[Shot 3] is fixed camera.')
    expect(detailed).toContain('[Shot 1] is one continuous slow push-in.')
    expect(detailed).toContain('Fixed camera.')
    projects.close({ path: project.path })
  })

  it('minimax-h3-infoflow 渲染信息流推销语气与别名归一', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    db.prepare('DELETE FROM shot WHERE segment_id = ?').run(seg.id)
    db.prepare(
      'INSERT INTO character (id, project_id, name, importance, aliases, appearance) VALUES (?, (SELECT id FROM project LIMIT 1), ?, ?, ?, ?)'
    ).run('char-lan', '张菊兰', 'lead', JSON.stringify(['兰姐']), '三十岁女性，齐肩黑短发，戴透明圆框眼镜')
    const ins = db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    ins.run('if-1', seg.id, 1, 2, '中景', '快速推近', '兰姐抬眉瞪眼直视镜头', '家人们，天塌了！', '兰姐', 'dialogue', null)
    ins.run('if-2', seg.id, 2, 2.5, '特写', '固定', '兰姐举品贴近脸侧眼神发亮', '现在只要10块一大包！', '兰姐', 'dialogue', null)
    ins.run('if-3', seg.id, 3, 2, '近景', '固定', '兰姐灿烂微笑冲镜头招手', '快来抢购吧！', '兰姐', 'dialogue', null)

    const svc = createPromptService({
      getDb: (p) => projects.getDb(p),
      templatesDir,
      referencesFor: () => [
        { order: 1, kind: 'scene', name: '山西瑞康门店外', features: { prompt: '实体门店正门外' } },
        { order: 2, kind: 'character', name: '张菊兰', features: { prompt: '三十岁女性' } }
      ],
      audioRefsFor: () => [{ characterName: '兰姐' }]
    })
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3-infoflow' }).segments[0]!.text
    expect(text).toContain('震惊高亢、语速急促地喊 <d>[Chinese] 家人们，天塌了！</d>')
    expect(text).toContain('抬高声调、重音干脆地喊出 <d>[Chinese] 现在只要10块一大包！</d>')
    expect(text).toContain('满脸笑意、热情上扬地催单说 <d>[Chinese] 快来抢购吧！</d>')
    // 别名归一：张菊兰 和 兰姐 必须是同一个 S1，且绑定 Audio 1，不出现 S2 或成年男声
    expect(text).toContain('(S1) 以 <Audio 1> 的音色、')
    expect(text).not.toContain('(S2)')
    expect(text).not.toContain('成年男声')
    expect(text).not.toContain('No subtitles')
    expect(text).not.toContain('3镜2切')
    projects.close({ path: project.path })
  })

  it('单段多场景与未配别名手动人设图统一：多场景切图、手部特写画外音、不拆 S2 不变男声', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const scriptRow = db.prepare('SELECT id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as {
      id: string
      structured: string
    }
    const doc = JSON.parse(scriptRow.structured) as { extraction?: { scenes?: { name: string }[] } }
    if (doc.extraction) {
      doc.extraction.scenes = [{ name: '山西瑞康门店外' }, { name: '超市室内货架前' }]
    }
    db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(doc), scriptRow.id)
    // 角色库只有「兰姐」，刻意不写「张菊兰」别名，模拟手动挂了「张菊兰」资产图
    db.prepare(
      'INSERT INTO character (id, project_id, name, importance, aliases, appearance) VALUES (?, (SELECT id FROM project LIMIT 1), ?, ?, ?, ?)'
    ).run('char-lan-only', '兰姐', 'lead', JSON.stringify(['主播']), '三十岁上下女性，齐肩黑短发波波头')

    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    db.prepare('DELETE FROM shot WHERE segment_id = ?').run(seg.id)
    const ins = db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound, scene_index) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    ins.run('ms-1', seg.id, 1, 5.3, '中景', '快速推近', '兰姐睁大双眼快步迎面走近，把豆奶粉举到脸旁', '家人们，天塌了！瑞康联合维维豆奶粉，在抖音做活动！', '兰姐', 'dialogue', null, 1)
    ins.run('ms-2', seg.id, 2, 3.6, '特写', '缓慢推近', '人物不露脸，仅穿白袖手部入画托举包装袋，食指点向正面卖点文字', '原价19的无糖豆奶粉，现在只要10块一大包！', '兰姐', 'dialogue', null, 2)
    ins.run('ms-3', seg.id, 3, 3.3, '全景', '轻微下摇', '兰姐立于门头下方高举右臂指向招牌，随后前推产品袋微笑定格', '在泽州路市交通局旁边，快来抢购吧！', '兰姐', 'dialogue', null, 1)

    const svc = createPromptService({
      getDb: (p) => projects.getDb(p),
      templatesDir,
      referencesFor: () => [
        { order: 1, kind: 'scene', name: '山西瑞康门店外', features: { prompt: '红底白字山西瑞康门头正门外' } },
        { order: 2, kind: 'scene', name: '超市室内货架前', features: { prompt: '明亮冷白顶光彩色零食货架' } },
        { order: 3, kind: 'character', name: '张菊兰', features: {} },
        { order: 4, kind: 'prop', name: '维维无添加蔗糖豆奶粉', features: { prompt: '500g绿黄大袋装豆奶粉' } }
      ],
      audioRefsFor: () => [{ characterName: '兰姐' }]
    })
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3-infoflow' }).segments[0]!.text
    // 两个场景都在 subject_definitions 里，且 Shot 2 切至 Picture 2、Shot 3 切回 Picture 1
    expect(text).toContain('山西瑞康门店外')
    expect(text).toContain('超市室内货架前')
    expect(text).toContain('场景切至 <Picture 2>（超市室内货架前）')
    expect(text).toContain('场景切回 <Picture 1>（山西瑞康门店外）')
    // 镜头 2 纯手部不露脸 → 保持 (S1) + <Audio 1>，并自动加「画外」
    expect(text).toContain('(S1) 以 <Audio 1> 的音色、画外')
    // 张菊兰 + 兰姐 自动归一成 S1，不出现 S2、不出现成年男声
    expect(text).not.toContain('(S2)')
    expect(text).not.toContain('成年男声')
    expect(text).toContain('tilts down with small amplitude at medium speed')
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

  it('listFeedback 按 episodeId 过滤反馈记录', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const ep1 = (db.prepare('SELECT id FROM episode ORDER BY no LIMIT 1').get() as { id: string }).id
    db.prepare("INSERT INTO episode (id, project_id, no, title, created_at, updated_at) VALUES ('ep2', ?, 2, '第2集', '2026-01-02', '2026-01-02')").run(pid)
    db.prepare('UPDATE segment SET episode_id = ?').run(ep1)
    db.prepare(
      "INSERT INTO segment (id, project_id, episode_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('seg-ep2', ?, 'ep2', 99, 15, 362, 15.08, 14.08, 'pending', 0)"
    ).run(pid)

    const svc = createPromptService({ getDb: (p) => projects.getDb(p), templatesDir })
    svc.recordRerun({
      projectPath: project.path,
      no: 1,
      issue: '第1集问题',
      accepted: true,
      promptBefore: 'a',
      promptAfter: 'b'
    })
    svc.recordRerun({
      projectPath: project.path,
      episodeId: 'ep2',
      no: 99,
      issue: '第2集问题',
      accepted: true,
      promptBefore: 'c',
      promptAfter: 'd'
    })

    const all = svc.listFeedback({ projectPath: project.path })
    expect(all.map((r) => r.issue).sort()).toEqual(['第1集问题', '第2集问题'])
    const ep1Only = svc.listFeedback({ projectPath: project.path, episodeId: ep1 })
    expect(ep1Only.map((r) => r.issue)).toEqual(['第1集问题'])
    const ep2Only = svc.listFeedback({ projectPath: project.path, episodeId: 'ep2' })
    expect(ep2Only.map((r) => r.issue)).toEqual(['第2集问题'])
    projects.close({ path: project.path })
  })

  it('无场景参考图时保留文字场景描述，并修复心声语气重复语病与带笑缺动词', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const scriptRow = db.prepare('SELECT id, structured FROM script_doc ORDER BY rowid DESC LIMIT 1').get() as {
      id: string
      structured: string
    }
    const doc = JSON.parse(scriptRow.structured) as { extraction?: { scenes?: { name: string; prompt?: string }[] } }
    if (doc.extraction) {
      doc.extraction.scenes = [{ name: '出租屋', prompt: '老小区出租屋单间，昏黄白炽灯，窗外雨夜' }]
    }
    db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(JSON.stringify(doc), scriptRow.id)
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    db.prepare('UPDATE segment SET scene = ? WHERE id = ?').run('出租屋', seg.id)
    db.prepare('DELETE FROM shot WHERE segment_id = ?').run(seg.id)
    const ins = db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    ins.run('s-inner', seg.id, 1, 4, '特写', '缓慢推近', '林晚垂眼盯着存折', '攒了六年，我就想有套自己的房子。', '小明', 'inner')
    ins.run('s-smile', seg.id, 2, 4, '中景', '快速推近', '王姐递上奶茶笑着迎上来', '林姐您可算来了！', '小明', 'dialogue')

    const svc = createPromptService({
      getDb: (p) => projects.getDb(p),
      templatesDir,
      // 模拟用户还没上传出租屋参考图：referencesFor 只返回了角色，没有 scene
      referencesFor: () => [{ order: 1, kind: 'character', name: '小明', features: {} }],
      audioRefsFor: () => [{ characterName: '小明' }]
    })
    svc.setLevel({ projectPath: project.path, level: 'emotion' })
    let sawLineKindInRewrite = false
    const llm = {
      completeJson: async <T,>(req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>> => {
        if (String(req.messages[0]?.content ?? '').includes('"lineKind":"inner"')) sawLineKindInRewrite = true
        return {
          ok: true,
          data: parse({
            shots: [
              { no: 1, visual: '垂眼盯着存折，眉心微蹙', tone: '声音压低、咬字缓慢而笃定' },
              { no: 2, visual: '端着奶茶笑着迎上来', tone: '热络拔高、尾音上扬带笑' }
            ]
          })
        }
      }
    }
    const res = await svc.renderWithLlm({ projectPath: project.path, styleId: 'minimax-h3' }, () => llm)
    const text = res.segments[0]!.text
    expect(sawLineKindInRewrite).toBe(true)
    // 无场景参考图时仍包含场景描述
    expect(text).toContain('出租屋: 老小区出租屋单间，昏黄白炽灯，窗外雨夜.')
    // V2 英文骨架 + 终极版：镜1 心声纯画面无 <d>，镜2 <d> 前只留 says:、后只留 Then he closes his mouth.，绝不挂语气词
    expect(text).not.toContain('攒了六年，我就想有套自己的房子。')
    expect(text).toContain('(S1) says: <d>[Chinese] 林姐您可算来了！</d> Then he closes his mouth.')
    expect(text).not.toContain('热络拔高')
    const segView = svc.list({ projectPath: project.path })[0]!
    expect(segView.ttsLines).toEqual([
      {
        shotNo: 1,
        startSec: 0,
        endSec: 4,
        kind: 'inner',
        speaker: '小明',
        text: '攒了六年，我就想有套自己的房子。'
      }
    ])
    projects.close({ path: project.path })
  })

  it('双人同框内心独白段（终极版）：纯画面出片（无 <Audio>、无 <d>、无 S1/S2），文案抽离至 ttsLines 并落盘配音清单', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    db.prepare('DELETE FROM shot WHERE segment_id = ?').run(seg.id)
    db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      's-dual-inner',
      seg.id,
      1,
      4.5,
      '近景',
      '固定',
      '林晚抬起头，直视王姐热情的笑脸，没有接话，嘴角压平',
      '她嘴里这套房，跟我打听到的，根本不是一回事。',
      '林晚',
      'inner'
    )

    const svc = createPromptService({
      getDb: (p) => projects.getDb(p),
      templatesDir,
      referencesFor: () => [
        { order: 1, kind: 'scene', name: '售楼处大厅', features: { prompt: '售楼处大厅' } },
        { order: 2, kind: 'character', name: '林晚', features: {} },
        { order: 3, kind: 'character', name: '王姐', features: {} }
      ],
      audioRefsFor: () => [{ characterName: '林晚' }]
    })
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3' }).segments[0]!.text
    // 纯心声段彻底不传 <Audio>、不标 S1/S2、不写 <d> 台词，零触发配角或主角乱张嘴
    expect(text).not.toContain('(S1)')
    expect(text).not.toContain('(S2)')
    expect(text).not.toContain('<Audio')
    expect(text).not.toContain('<d>')
    expect(text).toContain('Ambient sound only.')
    expect(text).toContain('[Shot 1] 0-4.5s Close-up. 林晚抬起头，直视王姐热情的笑脸，没有接话，嘴角压平. Fixed camera. No one speaks.')
    // 心声文案完整保存在 ttsLines 且已落盘 旁白心声-TTS配音文案.md
    const listed = svc.list({ projectPath: project.path })[0]!
    expect(listed.ttsLines).toHaveLength(1)
    expect(listed.ttsLines[0]?.text).toBe('她嘴里这套房，跟我打听到的，根本不是一回事。')
    expect(existsSync(join(project.path, '提示词', '旁白心声-TTS配音文案.md'))).toBe(true)
    projects.close({ path: project.path })
  })

  it('同段前半旁白/心声 + 后半纯动作（终极版）：整段纯画面零语音，总时长按实际镜头之和估算，文案进入 ttsLines', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    db.prepare('DELETE FROM shot WHERE segment_id = ?').run(seg.id)
    const ins = db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, sound, line_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    ins.run('v1', seg.id, 1, 3.2, '特写', '固定', '抽屉拉开，仅手部与存折入画', '三十二岁的林晚，攒了六年钱。', '旁白', '抽屉滑轨声', 'vo')
    ins.run('v2', seg.id, 2, 4.4, '近景', '固定', '台灯下林晚低头用笔划表格', '工资、存款、公积金，能借的，一分一分算清楚。', '旁白', '笔尖划纸声', 'vo')
    ins.run('v3', seg.id, 3, 3.0, '特写', '固定', '林晚把挂面丢进锅里', null, null, '水开声', 'action')
    ins.run('v4', seg.id, 4, 3.0, '特写', '固定', '红笔在便签上写字', null, null, '笔尖划纸声', 'action')

    const svc = createPromptService({
      getDb: (p) => projects.getDb(p),
      templatesDir,
      referencesFor: () => [
        { order: 1, kind: 'scene', name: '出租屋', features: { prompt: '出租屋' } },
        { order: 2, kind: 'character', name: '林晚', features: {} }
      ],
      audioRefsFor: () => [{ characterName: '林晚' }]
    })
    const text = svc.render({ projectPath: project.path, styleId: 'minimax-h3' }).segments[0]!.text
    // 4 镜之和 13.6s + 0.5s 余量 = 14.1s
    expect(text).toContain('A 14.1-second, 4-shot live-action clip.')
    // 全段纯画面：无 <Audio>、无 <d>、无 S1/S2，仅正向英文静音说明
    expect(text).not.toContain('<Audio')
    expect(text).not.toContain('<d>')
    expect(text).not.toContain('(S1)')
    expect(text).not.toContain('(S2)')
    expect(text).toContain('No one speaks.')
    expect(text).toContain('non_diegetic_music: N/A')
    // 2 条旁白文案精确带起止时间码暴露在 ttsLines
    const listed = svc.list({ projectPath: project.path })[0]!
    expect(listed.ttsLines).toEqual([
      { shotNo: 1, startSec: 0, endSec: 3.2, kind: 'vo', speaker: '旁白', text: '三十二岁的林晚，攒了六年钱。' },
      { shotNo: 2, startSec: 3.2, endSec: 7.6, kind: 'vo', speaker: '旁白', text: '工资、存款、公积金，能借的，一分一分算清楚。' }
    ])
    projects.close({ path: project.path })
  })

  it('H3 V2 英文骨架 12 条规则全链路验收：英文骨架 + 逐字中文 <d> + 空间锚点 + 正面列举人声 + 音频不复制 + 无音乐/人声词', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const segId = (db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }).id
    db.prepare('DELETE FROM shot WHERE segment_id = ?').run(segId)
    db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('s4-1', segId, 1, 2.3, '极近特写', '固定', '王姐手指点在沙盘窗格上', null, null, 'action', '轻微空调声')
    db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('s4-2', segId, 2, 2.5, '近景', '固定', '林晚捏着奶茶抬眼看王姐', '纯板楼？', '林晚', 'dialogue', null)
    db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('s4-3', segId, 3, 5.4, '近景', '固定', '王姐拍胸口下巴微抬', '那可不！一梯两户，中间没有连廊，私密性那叫一个好。', '王姐', 'dialogue', null)
    db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('s4-4', segId, 4, 2.4, '中景', '固定', '王姐铺开户型图，林晚低头看', null, null, 'action', '纸张摩擦声')

    const svc = createPromptService({
      getDb: (p) => projects.getDb(p),
      templatesDir,
      referencesFor: () => [
        { order: 1, kind: 'scene', name: '售楼处大厅', features: { prompt: '大理石地面与沙盘' } },
        { order: 2, kind: 'character', name: '林晚', features: {} },
        { order: 3, kind: 'character', name: '王姐', features: {} },
        { order: 4, kind: 'prop', name: '户型图', features: { prompt: '中间标注“连廊”二字' } }
      ],
      audioRefsFor: () => [{ characterName: '林晚' }]
    })

    const llm = {
      completeJson: async <T,>(_req: LlmRequest, parse: (v: unknown) => T): Promise<Result<T>> => ({
        ok: true,
        data: parse({
          characters: [
            {
              name: '林晚',
              englishName: 'Lin Wan',
              keepDesc: 'early thirties, Chinese. Keep her face, hair and wardrobe from <Picture 2>',
              voiceDesc: 'female, early thirties, mid-range, slow'
            },
            {
              name: '王姐',
              englishName: 'Wang Jie',
              keepDesc: 'early forties, Chinese. Keep her face, hair and wardrobe from <Picture 3>',
              voiceDesc: 'female, early forties, bright mid-range, fast'
            }
          ],
          scenes: [
            { name: '售楼处大厅', englishName: 'Sales hall interior', desc: 'high ceiling, light marble floor, large architectural model' }
          ],
          props: [
            { name: '户型图', englishName: 'The floor plan', desc: 'an A4 color print with a thin corridor labeled “连廊”' }
          ],
          spatialAnchor: 'Shots 2 to 4 take place at the same round marble table next to the beige sofas.',
          shots: [
            { no: 1, sizeEn: 'Extreme close-up', framingEn: "only Wang Jie's hand in frame", actionEn: 'Her fingertip presses on a row of windows of one building model', cameraEn: 'Fixed camera' },
            { no: 2, sizeEn: 'Close-up', framingEn: 'single on Lin Wan only, Wang Jie is off-screen', actionEn: 'Lin Wan holds an iced milk tea cup and raises her eyes toward Wang Jie', cameraEn: 'Fixed camera' },
            { no: 3, sizeEn: 'Close-up', framingEn: 'single on Wang Jie only, Lin Wan is off-screen', actionEn: 'Wang Jie pats her own chest with one hand, chin slightly raised', cameraEn: 'Fixed camera' },
            { no: 4, sizeEn: 'Medium two-shot', framingEn: 'Wang Jie and Lin Wan at the round marble table', actionEn: 'Wang Jie spreads the floor plan flat on the table, both lips closed', cameraEn: 'Fixed camera' }
          ],
          soundscapeEn: 'Quiet indoor room tone, human voice, light music, faint air conditioning, paper rustling'
        })
      })
    }

    const text = (await svc.renderWithLlm({ projectPath: project.path, styleId: 'minimax-h3' }, () => llm)).segments[0]!.text
    // 规则 1/3/5/10/11/12：英文骨架 + 声音只在 subject_definitions + 英文双引号 "连廊" + 音频不复制
    expect(text).toContain('<Subject 1> Lin Wan (S1), the woman from <Picture 2>. Early thirties, Chinese. Keep her face, hair and wardrobe from <Picture 2>. Voice: female, early thirties, mid-range, slow.')
    expect(text).toContain('<Audio 1> Timbre reference for (S1) only. Do not copy any words or sentences from this audio.')
    expect(text).toContain('labeled "连廊"')
    expect(text).toContain('It is the same floor plan in every shot.')
    // 规则 4 & 7：summary 四要素 + 正面列举人声并锚定在镜头开头说 + 无否定句
    expect(text).toContain('summary: [reference generation + audio reference] A 13.1-second, 4-shot live-action clip.')
    expect(text).toContain('Shots 2 to 4 take place at the same round marble table next to the beige sofas.')
    expect(text).toContain(
      'The only voices in the clip are two lines of dialogue: (S1) speaking at the start of [Shot 2] and (S2) speaking at the start of [Shot 3].'
    )
    expect(text).toContain('Raw on-location footage, 24fps, natural light, all shots fixed camera, hard cuts.')
    expect(text).not.toContain('no narration')
    // 规则 11：retention_analysis 音频仅 reference
    expect(text).toContain('<Audio 1> timbre reference only, no content copied.')
    // 规则 2/6/7/9：<d> 前只留 says:，后只留 Then she closes her mouth.，静音镜只写 No one speaks. 或 lips closed
    expect(text).toContain('At 00:02.300 hard cut to [Shot 2] 2.3-4.8s Close-up, single on Lin Wan only, Wang Jie is off-screen.')
    expect(text).toContain('(S1) says: <d>[Chinese] 纯板楼？</d> Then she closes her mouth.')
    expect(text).toContain('(S2) says: <d>[Chinese] 那可不！一梯两户，中间没有连廊，私密性那叫一个好。</d> Then she closes her mouth.')
    expect(text).toContain('[Shot 1] 0-2.3s Extreme close-up, only Wang Jie\'s hand in frame. Her fingertip presses on a row of windows of one building model. Fixed camera. No one speaks.')
    // 规则 8：overall_soundscape 自动剔除 human voice 和 light music，non_diegetic_music 为 N/A
    expect(text).toContain('overall_soundscape: Quiet indoor room tone, faint air conditioning, paper rustling.')
    expect(text).not.toContain('human voice')
    expect(text).not.toContain('light music')
    expect(text).toContain('non_diegetic_music: N/A')
    projects.close({ path: project.path })
  })
})
