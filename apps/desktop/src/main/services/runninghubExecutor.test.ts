import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createGenerationService } from './generationService'
import { createWorkflowService } from './workflowService'
import { createRunningHubExecutor } from './runninghubExecutor'

const graph = JSON.stringify({
  3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
  5: { class_type: 'LoadImage', inputs: { image: 'x.png' } }
})

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-rhx-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const db = projects.getDb(project.path)!
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  db.prepare(
    "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'pending', 0)"
  ).run(pid)
  const wf = createWorkflowService({ getDb: (p) => projects.getDb(p) })
  const profile = wf.importProfile({ projectPath: project.path, name: 'wf', workflowId: 'w1', graphJson: graph })
  const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
  const task = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p', profileId: profile.id })
  return { projects, project, profile, gen, task }
}

describe('runninghub executor', () => {
  it('uploads refs, submits, downloads into assets', async () => {
    const { projects, project, gen, task } = setup()
    const client = {
      upload: async () => ({ ok: true as const, data: 'api/x.png' }),
      createTask: async () => ({ ok: true as const, data: 't1' }),
      queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
      waitFor: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4' } })
    }
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1, 2, 3])
    })
    const r = await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(r.processed).toBe(1)
    expect(r.failed).toBe(0)
    const t = gen.list({ projectPath: project.path }).find((x) => x.id === task.id)
    expect(t?.state).toBe('done')
    expect(existsSync(join(project.path, t!.file!))).toBe(true)
    expect(t!.file).toContain('生成/段01/段01-V1.mp4')
    const versions = gen.versions({ projectPath: project.path, segmentNo: 1 })
    expect(versions).toHaveLength(1)
    expect(versions[0]?.version).toBe(1)
    projects.close({ path: project.path })
  })

  it('fails when profile missing', async () => {
    const { projects, project, gen, task: pre } = setup()
    gen.cancel({ projectPath: project.path, id: pre.id })
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const client = {
      upload: async () => ({ ok: true as const, data: 'x' }),
      createTask: async () => ({ ok: true as const, data: 't' }),
      queryTask: async () => ({ ok: true as const, data: { taskId: 't', status: 'succeeded' as const } }),
      waitFor: async () => ({ ok: true as const, data: { taskId: 't', status: 'succeeded' as const, fileUrl: 'u' } })
    }
    const exec = createRunningHubExecutor(project.path, { getDb: (p) => projects.getDb(p), client })
    await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(gen.list({ projectPath: project.path }).find((x) => x.id === t.id)?.state).toBe('failed')
    projects.close({ path: project.path })
  })
})
