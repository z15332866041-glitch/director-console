import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createGenerationService } from './generationService'
import { createWorkflowService } from './workflowService'
import { createRunningHubExecutor } from './runninghubExecutor'
import type { DatabaseSync } from 'node:sqlite'

/** 每次生成都过场景门禁：测试项目补一个真实存在的场景图。 */
function seedScene(projectPath: string, db: DatabaseSync): void {
  db.prepare("UPDATE segment SET scene = '客厅'").run()
  const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  mkdirSync(join(projectPath, '资产', 'scene'), { recursive: true })
  writeFileSync(join(projectPath, '资产', 'scene', '客厅.png'), Buffer.from('scene'))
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
}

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
  seedScene(project.path, db)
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
    seedScene(project.path, db)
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
      cancel: async () => ({ ok: true as const, data: undefined }),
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

  it('degrades enqueue when profile has no audio slot', () => {
    const { projects, project, profile, gen } = audioSetup(true)
    const wfNoAudio = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const plain = wfNoAudio.importProfile({
      projectPath: project.path,
      name: 'plain',
      workflowId: 'w2',
      graphJson: graph
    })
    const task = gen.enqueue({
      projectPath: project.path,
      segmentNo: 1,
      prompt: 'p',
      profileId: plain.id,
      audioRefs: ['资产/音色/a-10s.wav']
    })
    expect(task.request?.audio).toMatchObject({ requested: 1, effective: 0, degradedReason: 'no_audio_slot' })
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
      cancel: async () => ({ ok: true as const, data: undefined }),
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
    // v13 起按集隔离：默认集也写 生成/第01集/段01/...
    expect(t!.file).toContain('生成/第01集/段01/段01-V1.mp4')
    const versions = gen.versions({ projectPath: project.path, segmentNo: 1 })
    expect(versions).toHaveLength(1)
    expect(versions[0]?.version).toBe(1)
    projects.close({ path: project.path })
  })

  it('fails when profile missing', async () => {
    const { projects, project, gen, task: pre } = setup()
    gen.cancel({ projectPath: project.path, id: pre.id })
    // 先入队（只有一个档案会自动绑定），再删掉档案，模拟「档案被删/导入失败」
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    projects.getDb(project.path)!.prepare('DELETE FROM workflow_profile').run()
    const client = {
      upload: async () => ({ ok: true as const, data: 'x' }),
      createTask: async () => ({ ok: true as const, data: 't' }),
      queryTask: async () => ({ ok: true as const, data: { taskId: 't', status: 'succeeded' as const } }),
      cancel: async () => ({ ok: true as const, data: undefined }),
      waitFor: async () => ({ ok: true as const, data: { taskId: 't', status: 'succeeded' as const, fileUrl: 'u' } })
    }
    const exec = createRunningHubExecutor(project.path, { getDb: (p) => projects.getDb(p), client })
    await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(gen.list({ projectPath: project.path }).find((x) => x.id === t.id)?.state).toBe('failed')
    projects.close({ path: project.path })
  })

  it('等待结束后发现已中断：不下载、不落库、不记账', async () => {
    const { projects, project, gen, task } = setup()
    let usage = 0
    const client = {
      upload: async () => ({ ok: true as const, data: 'api/x.png' }),
      createTask: async () => ({ ok: true as const, data: 't1' }),
      queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
      cancel: async () => ({ ok: true as const, data: undefined }),
      waitFor: async () => {
        gen.cancel({ projectPath: project.path, id: task.id })
        return { ok: true as const, data: { taskId: 't1', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4' } }
      }
    }
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1]),
      onUsage: () => {
        usage++
      }
    })
    const r = await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(r.cancelled).toBe(1)
    expect(r.failed).toBe(0)
    expect(usage).toBe(0)
    const row = gen.list({ projectPath: project.path }).find((x) => x.id === task.id)
    expect(row?.state).toBe('cancelled')
    expect(row?.file).toBeNull()
    expect(existsSync(join(project.path, '生成', '第01集', '段01', '段01-V1.mp4'))).toBe(false)
    projects.close({ path: project.path })
  })

  it('passes consumeCoins to onUsage', async () => {
    const { projects, project, gen } = setup()
    const seen: number[] = []
    const client = {
      upload: async () => ({ ok: true as const, data: 'api/x.png' }),
      createTask: async () => ({ ok: true as const, data: 't1' }),
      queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
      cancel: async () => ({ ok: true as const, data: undefined }),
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

describe('runninghub executor duration', () => {
  const durationGraph = JSON.stringify({
    3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
    33: { class_type: 'MiniMaxH3ReferenceToVideo', inputs: { prompt: '', length: 124 } }
  })

  interface Captured {
    list: { nodeId: string; fieldName: string; fieldValue: string }[]
  }

  function fakeClient(captured: Captured) {
    return {
      upload: async () => ({ ok: true as const, data: 'api/x.png' }),
      createTask: async (input: { nodeInfoList: Captured['list'] }) => {
        captured.list = input.nodeInfoList
        return { ok: true as const, data: 't1' }
      },
      queryTask: async () => ({ ok: true as const, data: { taskId: 't1', status: 'succeeded' as const } }),
      cancel: async () => ({ ok: true as const, data: undefined }),
      waitFor: async () => ({
        ok: true as const,
        data: { taskId: 't1', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4' }
      })
    }
  }

  function durationSetup(contentSec: number, graphJson = durationGraph) {
    const root = mkdtempSync(join(tmpdir(), 'dc-rhd-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    db.prepare(
      "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, ?, 'pending', 0)"
    ).run(pid, contentSec)
    seedScene(project.path, db)
    const wf = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const profile = wf.importProfile({ projectPath: project.path, name: 'wf', workflowId: 'w1', graphJson })
    const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
    const task = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p', profileId: profile.id })
    return { projects, project, profile, gen, task }
  }

  it('按段内容时长注入帧数（12.67 → 328），封顶 15s（20 → 360）', async () => {
    const captured: Captured = { list: [] }
    const a = durationSetup(12.67)
    const execA = createRunningHubExecutor(a.project.path, {
      getDb: (p) => a.projects.getDb(p),
      client: fakeClient(captured),
      download: async () => Buffer.from([1])
    })
    expect((await a.gen.runQueue({ projectPath: a.project.path, executor: execA })).failed).toBe(0)
    expect(captured.list.find((n) => n.nodeId === '33' && n.fieldName === 'length')?.fieldValue).toBe('328')
    a.projects.close({ path: a.project.path })

    const b = durationSetup(20)
    const execB = createRunningHubExecutor(b.project.path, {
      getDb: (p) => b.projects.getDb(p),
      client: fakeClient(captured),
      download: async () => Buffer.from([1])
    })
    expect((await b.gen.runQueue({ projectPath: b.project.path, executor: execB })).failed).toBe(0)
    expect(captured.list.find((n) => n.nodeId === '33' && n.fieldName === 'length')?.fieldValue).toBe('360')
    b.projects.close({ path: b.project.path })
  })

  it('seconds 槽发送保留 1 位小数的秒数', async () => {
    const captured: Captured = { list: [] }
    const secondsGraph = JSON.stringify({
      3: { class_type: 'CLIPTextEncode', inputs: { text: 'a' } },
      40: { class_type: 'SomeVideoNode', inputs: { duration: 6 } }
    })
    const { projects, project, gen } = durationSetup(12.67, secondsGraph)
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client: fakeClient(captured),
      download: async () => Buffer.from([1])
    })
    expect((await gen.runQueue({ projectPath: project.path, executor: exec })).failed).toBe(0)
    expect(captured.list.find((n) => n.nodeId === '40' && n.fieldName === 'duration')?.fieldValue).toBe('13.7')
    projects.close({ path: project.path })
  })

  it('没有时长槽时不发送时长项', async () => {
    const captured: Captured = { list: [] }
    const { projects, project, gen } = setup()
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client: fakeClient(captured),
      download: async () => Buffer.from([1])
    })
    expect((await gen.runQueue({ projectPath: project.path, executor: exec })).failed).toBe(0)
    expect(captured.list.map((n) => n.fieldName)).toEqual(['text'])
    projects.close({ path: project.path })
  })

  it('旧档案缺时长槽时用 source_graph 补探测并写回，保留原有槽位', async () => {
    const captured: Captured = { list: [] }
    const { projects, project, profile, gen } = durationSetup(12.67)
    const db = projects.getDb(project.path)!
    const readMapping = (): { nodeId: string; classType: string; fieldName: string; mediaType: string }[] =>
      JSON.parse(
        (db.prepare('SELECT mapping FROM workflow_profile WHERE id = ?').get(profile.id) as { mapping: string }).mapping
      ) as { nodeId: string; classType: string; fieldName: string; mediaType: string }[]
    const full = readMapping()
    const textOnly = full.filter((s) => s.mediaType !== 'duration')
    expect(full.some((s) => s.mediaType === 'duration')).toBe(true)
    // 模拟旧版探测结果：mapping 里只有文本/图片等槽，没有 duration
    db.prepare('UPDATE workflow_profile SET mapping = ? WHERE id = ?').run(JSON.stringify(textOnly), profile.id)

    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client: fakeClient(captured),
      download: async () => Buffer.from([1])
    })
    expect((await gen.runQueue({ projectPath: project.path, executor: exec })).failed).toBe(0)
    expect(captured.list.find((n) => n.nodeId === '33' && n.fieldName === 'length')?.fieldValue).toBe('328')

    const after = readMapping()
    expect(after.filter((s) => s.mediaType !== 'duration')).toEqual(textOnly)
    expect(after.some((s) => s.mediaType === 'duration' && s.nodeId === '33' && s.fieldName === 'length')).toBe(true)
    projects.close({ path: project.path })
  })
})
