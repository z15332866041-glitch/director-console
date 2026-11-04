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

describe('runninghub executor audio', () => {
  const audioGraph = JSON.stringify({
    3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
    7: { class_type: 'LoadAudio', inputs: { audio: 'x.wav' } }
  })

  function audioSetup(withAudioSlot: boolean) {
    const root = mkdtempSync(join(tmpdir(), 'dc-rha-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    db.prepare(
      "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 14.08, 'pending', 0)"
    ).run(pid)
    const wf = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const profile = wf.importProfile({
      projectPath: project.path,
      name: 'wf',
      workflowId: 'w1',
      graphJson: withAudioSlot ? audioGraph : graph
    })
    const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
    const task = gen.enqueue({
      projectPath: project.path,
      segmentNo: 1,
      prompt: 'p',
      profileId: profile.id,
      ...(withAudioSlot ? { audioRefs: ['资产/音色/a-10s.wav'] } : { audioRefs: ['资产/音色/a-10s.wav'] })
    })
    return { projects, project, profile, gen, task }
  }

  it('injects audio into audio slot', async () => {
    const { projects, project, gen } = audioSetup(true)
    let nodeInfo: { nodeId: string; fieldName: string; fieldValue: string }[] = []
    const client = {
      upload: async () => ({ ok: true as const, data: 'api/a.wav' }),
      createTask: async (input: { nodeInfoList: typeof nodeInfo }) => {
        nodeInfo = input.nodeInfoList
        return { ok: true as const, data: 't1' }
      },
      queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
      waitFor: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4' } })
    }
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1])
    })
    const r = await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(r.failed).toBe(0)
    expect(nodeInfo.some((n) => n.nodeId === '7' && n.fieldValue === 'api/a.wav')).toBe(true)
    projects.close({ path: project.path })
  })

  it('blocks enqueue when profile has no audio slot', () => {
    const { projects, project, profile, gen } = audioSetup(true)
    const wfNoAudio = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const plain = wfNoAudio.importProfile({
      projectPath: project.path,
      name: 'plain',
      workflowId: 'w2',
      graphJson: graph
    })
    expect(() =>
      gen.enqueue({
        projectPath: project.path,
        segmentNo: 1,
        prompt: 'p',
        profileId: plain.id,
        audioRefs: ['资产/音色/a-10s.wav']
      })
    ).toThrowError(/音频槽位/)
    expect(profile.id).toBeTruthy()
    projects.close({ path: project.path })
  })
})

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

  it('passes consumeCoins to onUsage', async () => {
    const { projects, project, gen } = setup()
    const seen: number[] = []
    const client = {
      upload: async () => ({ ok: true as const, data: 'api/x.png' }),
      createTask: async () => ({ ok: true as const, data: 't1' }),
      queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
      waitFor: async () => ({
        ok: true as const,
        data: { taskId: 't1', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4', costCoins: 104 }
      })
    }
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1]),
      onUsage: (info) => {
        if (typeof info.costCoins === 'number') seen.push(info.costCoins)
      }
    })
    await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(seen).toEqual([104])
    projects.close({ path: project.path })
  })
})
