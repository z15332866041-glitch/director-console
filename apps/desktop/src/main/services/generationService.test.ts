import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createStoryboardService } from './storyboardService'
import { createGenerationService } from './generationService'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-gen-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const src = join(root, 'a.txt')
  writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
  const script = createScriptService({ getDb: (p) => projects.getDb(p) })
  await script.importScript({ projectPath: project.path, sourcePath: src })
  await script.extract({
    projectPath: project.path,
    llm: {
      completeJson: async <T,>(_r: unknown, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({ docType: 'prose', characters: [], scenes: [], dialogue: [], suggestions: [] })
      })
    }
  })
  const board = createStoryboardService({ getDb: (p) => projects.getDb(p) })
  await board.generate({
    projectPath: project.path,
    llm: {
      completeJson: async <T,>(_r: unknown, parse: (v: unknown) => T) => ({
        ok: true as const,
        data: parse({ shots: [{ sceneIndex: 1, visual: 'v', durSec: 5 }], notes: [] })
      })
    },
    mode: 'all'
  })
  return { projects, project, gen: createGenerationService({ getDb: (p) => projects.getDb(p) }) }
}

describe('generationService', () => {
  it('enqueues and runs tasks', async () => {
    const { projects, project, gen } = await setup()
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p1' })
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p2' })
    expect(gen.list({ projectPath: project.path })).toHaveLength(2)
    const r = await gen.runQueue({
      projectPath: project.path,
      executor: async () => ({ ok: true, file: 'out.mp4' })
    })
    expect(r.processed).toBe(2)
    expect(gen.list({ projectPath: project.path }).every((t) => t.state === 'done')).toBe(true)
    projects.close({ path: project.path })
  })

  it('records failures and allows retry', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const r = await gen.runQueue({
      projectPath: project.path,
      executor: async () => ({ ok: false, code: 'TIMEOUT', message: 'timeout' })
    })
    expect(r.failed).toBe(1)
    expect(gen.list({ projectPath: project.path })[0]?.state).toBe('failed')
    gen.retry({ projectPath: project.path, id: t.id })
    expect(gen.list({ projectPath: project.path })[0]?.state).toBe('queued')
    projects.close({ path: project.path })
  })

  it('retries retryable failures with backoff', async () => {
    const { projects, project, gen } = await setup()
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    let calls = 0
    const r = await gen.runQueue({
      projectPath: project.path,
      baseDelayMs: 0,
      maxAttempts: 3,
      executor: async () => {
        calls++
        if (calls < 3) return { ok: false, code: 'TIMEOUT', message: 't', retryable: true }
        return { ok: true, file: 'ok.mp4' }
      }
    })
    expect(r.retried).toBe(2)
    expect(r.failed).toBe(0)
    expect(gen.list({ projectPath: project.path })[0]?.state).toBe('done')
    projects.close({ path: project.path })
  })

  it('does not retry non-retryable failures', async () => {
    const { projects, project, gen } = await setup()
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    let calls = 0
    const r = await gen.runQueue({
      projectPath: project.path,
      baseDelayMs: 0,
      executor: async () => {
        calls++
        return { ok: false, code: 'AUTH', message: 'no', retryable: false }
      }
    })
    expect(calls).toBe(1)
    expect(r.failed).toBe(1)
    projects.close({ path: project.path })
  })

  it('recovers interrupted running tasks', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const db = projects.getDb(project.path)!
    db.prepare("UPDATE generation SET state = 'running' WHERE id = ?").run(t.id)
    const r = gen.recover({ projectPath: project.path })
    expect(r.interrupted).toBe(1)
    expect(gen.list({ projectPath: project.path })[0]?.state).toBe('failed')
    expect(gen.list({ projectPath: project.path })[0]?.errorCode).toBe('INTERRUPTED')
    projects.close({ path: project.path })
  })

  it('reruns a task as a new version', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const again = gen.rerun({ projectPath: project.path, id: t.id })
    expect(again.version).toBe(2)
    expect(again.state).toBe('queued')
    expect(gen.list({ projectPath: project.path })).toHaveLength(2)
    projects.close({ path: project.path })
  })

  it('cancels queued tasks', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    gen.cancel({ projectPath: project.path, id: t.id })
    expect(gen.list({ projectPath: project.path })[0]?.state).toBe('cancelled')
    projects.close({ path: project.path })
  })
})
