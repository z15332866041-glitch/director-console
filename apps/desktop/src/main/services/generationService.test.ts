import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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
        data: parse({ docType: 'prose', characters: [], scenes: [{ name: '客厅' }], dialogue: [], suggestions: [] })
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
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  mkdirSync(join(project.path, '资产', 'scene'), { recursive: true })
  writeFileSync(join(project.path, '资产', 'scene', '客厅.png'), Buffer.from('scene'))
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(
    'asset-scene-客厅',
    pid,
    'scene',
    '客厅',
    '[]',
    JSON.stringify([{ path: '资产/scene/客厅.png', sha256: '0'.repeat(64), bytes: 5 }]),
    JSON.stringify({ prompt: '客厅' }),
    'ready'
  )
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

  it('只有排队中/运行中的任务可中断', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    await gen.runQueue({ projectPath: project.path, executor: async () => ({ ok: true, file: 'out.mp4' }) })
    expect(() => gen.cancel({ projectPath: project.path, id: t.id })).toThrowError(/只有排队中\/运行中/)
    projects.close({ path: project.path })
  })

  it('运行中取消：跳过落库并返回 cancelled', async () => {
    const { projects, project, gen } = await setup()
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const r = await gen.runQueue({
      projectPath: project.path,
      executor: async (task) => {
        gen.cancel({ projectPath: project.path, id: task.id })
        return { ok: true, file: 'should-not-land.mp4' }
      }
    })
    expect(r.cancelled).toBe(1)
    expect(r.failed).toBe(0)
    const row = gen.list({ projectPath: project.path })[0]
    expect(row?.state).toBe('cancelled')
    expect(row?.file).toBeNull()
    projects.close({ path: project.path })
  })

  it('开始前已取消的任务直接跳过，不执行执行器', async () => {
    const { projects, project, gen } = await setup()
    const a = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'a' })
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'b' })
    gen.cancel({ projectPath: project.path, id: a.id })
    let calls = 0
    const r = await gen.runQueue({
      projectPath: project.path,
      executor: async () => {
        calls++
        return { ok: true, file: 'out.mp4' }
      }
    })
    expect(calls).toBe(1)
    expect(r.processed).toBe(1)
    expect(gen.list({ projectPath: project.path }).find((x) => x.id === a.id)?.state).toBe('cancelled')
    projects.close({ path: project.path })
  })

  it('缺场景图拒绝生成', async () => {
    const { projects, project, gen } = await setup()
    const db = projects.getDb(project.path)!
    db.prepare("UPDATE asset SET images = '[]' WHERE kind = 'scene'").run()
    expect(() => gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })).toThrowError(/缺场景图/)
    projects.close({ path: project.path })
  })
})
