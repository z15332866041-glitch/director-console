import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createPromptService } from './promptService'
import { appError } from '@dc/contracts'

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
    expect(text).toContain('时长预算')
    expect(text).toContain('小明起身')
    expect(text).not.toContain('{{')
    expect(existsSync(r.files[0]!)).toBe(true)
    expect(readFileSync(r.files[0]!, 'utf-8')).toContain('小明')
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
})
