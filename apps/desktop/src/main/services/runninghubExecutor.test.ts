import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createGenerationService } from './generationService'
import { createWorkflowService } from './workflowService'
import { appError, err, ok } from '@dc/contracts'
import type { RunningHubClient } from '@dc/adapters'
import { alignDimensionsTo16, buildPrunedWorkflowGraph, createRunningHubExecutor } from './runninghubExecutor'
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
    // 成片视频绝不再污染图片资产表 asset（防止资产页出现裂图「片段-xxxxxxxx」卡片）
    const leakedAssets = projects
      .getDb(project.path)!
      .prepare("SELECT id FROM asset WHERE kind = 'generated'")
      .all()
    expect(leakedAssets).toHaveLength(0)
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

  it('按段内容时长注入帧数（12.67 → 316），封顶 15s（20 → 360）', async () => {
    const captured: Captured = { list: [] }
    const a = durationSetup(12.67)
    const execA = createRunningHubExecutor(a.project.path, {
      getDb: (p) => a.projects.getDb(p),
      client: fakeClient(captured),
      download: async () => Buffer.from([1])
    })
    expect((await a.gen.runQueue({ projectPath: a.project.path, executor: execA })).failed).toBe(0)
    expect(captured.list.find((n) => n.nodeId === '33' && n.fieldName === 'length')?.fieldValue).toBe('316')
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
    expect(captured.list.find((n) => n.nodeId === '40' && n.fieldName === 'duration')?.fieldValue).toBe('13.2')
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
    expect(captured.list.find((n) => n.nodeId === '33' && n.fieldName === 'length')?.fieldValue).toBe('316')

    const after = readMapping()
    expect(after.filter((s) => s.mediaType !== 'duration')).toEqual(textOnly)
    expect(after.some((s) => s.mediaType === 'duration' && s.nodeId === '33' && s.fieldName === 'length')).toBe(true)
    projects.close({ path: project.path })
  })

  it('开启 dynamicPruneUnusedSlots 时按实际素材裁掉空图/空音槽位并透传 instanceType', async () => {
    const h3Graph = JSON.stringify({
      2: { class_type: 'LoadImage', inputs: { image: 'slot1.png' } },
      3: { class_type: 'LoadImage', inputs: { image: 'slot2.png' } },
      4: { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      5: { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      33: {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: {
          prompt: '',
          width: 768,
          height: 1344,
          length: 124,
          'ref_images.ref_image_0': ['2', 0],
          'ref_images.ref_image_1': ['3', 0],
          'ref_images.ref_image_2': ['4', 0],
          'ref_images.ref_image_3': ['5', 0],
          'ref_audios.ref_audio_0': ['48', 0]
        }
      },
      35: { class_type: 'RandomNoise', inputs: { noise_seed: 111 } },
      48: { class_type: 'LoadAudio', inputs: { audio: 'voice.wav' } },
      49: { class_type: 'LoadAudio', inputs: { audio: 'None' } }
    })
    const root = mkdtempSync(join(tmpdir(), 'dc-rhp-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    db.prepare(
      "INSERT INTO segment (id, project_id, no, requested_sec, frames, actual_sec, content_sec, status, current_version) VALUES ('s1', ?, 1, 15, 362, 15.08, 12.67, 'pending', 0)"
    ).run(pid)
    seedScene(project.path, db)
    const wf = createWorkflowService({ getDb: (p) => projects.getDb(p) })
    const profile = wf.importProfile({ projectPath: project.path, name: 'h3', workflowId: '2130224483133906946', graphJson: h3Graph })
    const gen = createGenerationService({ getDb: (p) => projects.getDb(p) })
    gen.enqueue({
      projectPath: project.path,
      segmentNo: 1,
      prompt: 'test prompt',
      profileId: profile.id,
      references: ['资产/scene/客厅.png'],
      audioRefs: []
    })

    let uploadedCount = 0
    let sentWorkflow: string | undefined
    let sentInstanceType: string | undefined
    const client = {
      upload: async () => {
        uploadedCount++
        return { ok: true as const, data: `api/up-${uploadedCount}.png` }
      },
      createTask: async (input: { workflow?: string; instanceType?: string }) => {
        sentWorkflow = input.workflow
        sentInstanceType = input.instanceType
        return { ok: true as const, data: 't-pruned' }
      },
      queryTask: async () => ({ ok: true as const, data: { taskId: 't-pruned', status: 'succeeded' as const } }),
      cancel: async () => ({ ok: true as const, data: undefined }),
      waitFor: async () => ({
        ok: true as const,
        data: { taskId: 't-pruned', status: 'succeeded' as const, fileUrl: 'http://x/a.mp4' }
      })
    }
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      instanceType: 'plus',
      dynamicPruneUnusedSlots: true,
      silencePath: join(project.path, '资产/scene/客厅.png'),
      download: async () => Buffer.from([1])
    })
    const res = await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(res.failed).toBe(0)
    expect(uploadedCount).toBe(1) // 未传静音占位，仅上传 1 张实际参考图
    expect(sentInstanceType).toBe('plus')
    expect(sentWorkflow).toBeTruthy()
    const g = JSON.parse(sentWorkflow!) as Record<string, { inputs: Record<string, unknown> }>
    expect(Object.keys(g)).toEqual(expect.arrayContaining(['2', '33', '35']))
    expect(g['3']).toBeUndefined()
    expect(g['4']).toBeUndefined()
    expect(g['5']).toBeUndefined()
    expect(g['48']).toBeUndefined()
    expect(g['49']).toBeUndefined()
    expect(g['33']!.inputs['ref_images.ref_image_0']).toEqual(['2', 0])
    expect(g['33']!.inputs['ref_images.ref_image_1']).toBeUndefined()
    expect(g['33']!.inputs['ref_audios.ref_audio_0']).toBeUndefined()
    expect(g['33']!.inputs['width']).toBe(1344)
    expect(g['33']!.inputs['height']).toBe(768)
    expect(g['33']!.inputs['length']).toBe(316)
    expect(g['35']!.inputs['noise_seed']).not.toBe(111)
    projects.close({ path: project.path })
  })

  it('同素材复用 SHA-256 上传缓存（第二次 0 上传），且支持温和压缩上传与缓存失效自动重传', async () => {
    const { projects, project, profile, gen } = setup()
    const imgPath = join(project.path, '资产', 'ref.png')
    mkdirSync(join(project.path, '资产'), { recursive: true })
    writeFileSync(imgPath, Buffer.alloc(1024, 7))

    // 绑定真实参考图到任务
    const db = projects.getDb(project.path)!
    const firstTask = gen.list({ projectPath: project.path })[0]!
    const reqObj = { ...(firstTask.request ?? {}), references: ['资产/ref.png'] }
    db.prepare('UPDATE generation SET request = ? WHERE id = ?').run(JSON.stringify(reqObj), firstTask.id)

    const uploadCache = new Map<string, { fileName: string; cachedAt: number }>()
    const uploadedFiles: string[] = []
    let failFirstCachedCreate = false
    let createCalls = 0
    const client: RunningHubClient = {
      upload: async () => ok('unused'),
      uploadBuffer: async (_bytes, fileName) => {
        uploadedFiles.push(fileName)
        return ok(`cloud/${uploadedFiles.length}-${fileName}`)
      },
      createTask: async () => {
        createCalls++
        if (failFirstCachedCreate) {
          failFirstCachedCreate = false
          return err(appError('run', 'PROVIDER_ERROR', 'file not found'))
        }
        return ok(`task-${createCalls}`)
      },
      queryTask: async (taskId) => ok({ taskId, status: 'succeeded', fileUrl: 'https://x/v.mp4' }),
      waitFor: async (taskId) => ok({ taskId, status: 'succeeded', fileUrl: 'https://x/v.mp4' }),
      cancel: async () => ok(undefined)
    }

    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      uploadCache,
      uploadCacheNamespace: 'test-ns',
      optimizeImage: (bytes, name) => ({ bytes: bytes.subarray(0, 256), fileName: name.replace(/\.png$/, '.jpg'), compressed: true }),
      download: async () => Buffer.from([1, 2, 3])
    })

    // 第 1 次运行：触发温和压缩并上传 1 次，拿到 cloud/1-ref.jpg 进缓存
    expect((await gen.runQueue({ projectPath: project.path, executor: exec })).failed).toBe(0)
    expect(uploadedFiles).toEqual(['ref.jpg'])
    expect(uploadCache.size).toBe(1)

    // 第 2 次重跑同一张图：命中缓存，0 次上传！
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: '第二版', profileId: profile.id, references: ['资产/ref.png'] })
    expect((await gen.runQueue({ projectPath: project.path, executor: exec })).failed).toBe(0)
    expect(uploadedFiles).toHaveLength(1)

    // 第 3 次重跑模拟云端清理了旧文件：createTask 报错 → 自动清缓存并鲜活重传一次后成功
    failFirstCachedCreate = true
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: '第三版', profileId: profile.id, references: ['资产/ref.png'] })
    expect((await gen.runQueue({ projectPath: project.path, executor: exec })).failed).toBe(0)
    expect(uploadedFiles).toHaveLength(2)
    projects.close({ path: project.path })
  })

  it('中断后 0ms 立刻点重试：第 1 次远程任务必须被立即 cancel，绝不会因 DB 改回 queued 而逃脱中断', async () => {
    const { projects, project, gen } = setup()
    const task = gen.list({ projectPath: project.path })[0]!
    const cancelledRemoteIds: string[] = []
    let createSeq = 0
    let run1Waiting!: () => void
    const run1EnteredWait = new Promise<void>((resolve) => {
      run1Waiting = resolve
    })

    const client: RunningHubClient = {
      upload: async () => ok('cloud/ref.png'),
      createTask: async () => {
        createSeq++
        return ok(`rh-run-${createSeq}`)
      },
      queryTask: async (taskId) => ok({ taskId, status: 'succeeded', fileUrl: 'https://x/v.mp4' }),
      waitFor: async (taskId, opts) => {
        if (taskId === 'rh-run-1') {
          run1Waiting()
          // 模拟长耗时任务：只有收到 signal.abort 才会立刻退出；否则会挂起
          return new Promise((resolve) => {
            const onAbort = (): void => resolve(err(appError('run', 'PROVIDER_ERROR', 'aborted', { retryable: false })))
            if (opts?.signal?.aborted) {
              onAbort()
              return
            }
            opts?.signal?.addEventListener('abort', onAbort, { once: true })
          })
        }
        return ok({ taskId, status: 'succeeded', fileUrl: 'https://x/v2.mp4' })
      },
      cancel: async (taskId) => {
        cancelledRemoteIds.push(taskId)
        return ok(undefined)
      }
    }

    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1, 2, 3])
    })

    const queuePromise = gen.runQueue({ projectPath: project.path, executor: exec })
    await run1EnteredWait

    // 复现真实竞态：点中断后 0ms 立刻点重试，把同一行 DB state 从 cancelled 改回 queued！
    gen.cancel({ projectPath: project.path, id: task.id })
    gen.retry({ projectPath: project.path, id: task.id })

    const summary = await queuePromise
    // 第 1 次 rh-run-1 必须被立即向 RunningHub 取消，且整个队列随后只跑第 2 次 rh-run-2 并成功落库
    expect(cancelledRemoteIds).toEqual(['rh-run-1'])
    expect(summary.cancelled).toBe(1)
    expect(summary.failed).toBe(0)
    const after = gen.list({ projectPath: project.path })[0]!
    expect(after.state).toBe('done')
    expect(after.remoteTaskId).toBe('rh-run-2')
    projects.close({ path: project.path })
  })

  it('有分镜行时按实际剩余镜头总时长注入帧数（13.5s → 336 帧），不再按 15s 容器上限虚填空白尾巴', async () => {
    const captured: Captured = { list: [] }
    const ctx = durationSetup(14.58)
    const db = ctx.projects.getDb(ctx.project.path)!
    const insShot = db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    insShot.run('sh1', 's1', 1, 6.5, '特写', '缓慢推近', '桌上摊着存折', '心声', '苏晴', 'inner')
    insShot.run('sh2', 's1', 2, 2.5, '中景', '轻微下摇', '封纸箱', null, null, 'action')
    insShot.run('sh3', 's1', 3, 2.0, '特写', '固定', '滴水落盆', null, null, 'action')
    insShot.run('sh4', 's1', 4, 2.5, '近景', '缓慢推近', '纸上画红线', null, null, 'action')
    const exec = createRunningHubExecutor(ctx.project.path, {
      getDb: (p) => ctx.projects.getDb(p),
      client: fakeClient(captured),
      download: async () => Buffer.from([1, 2, 3])
    })
    expect((await ctx.gen.runQueue({ projectPath: ctx.project.path, executor: exec })).failed).toBe(0)
    // 13.5s + 0.5s 余量 = 14.0s * 24fps = 336 帧（而非 14.58 + 0.5 → 360 帧）
    expect(captured.list.find((n) => n.nodeId === '33' && n.fieldName === 'length')?.fieldValue).toBe('336')
    ctx.projects.close({ path: ctx.project.path })
  })

  it('拿到 remoteTaskId 后即使轮询返回可重试错误也绝不再调用 createTask 重复扣费', async () => {
    const { projects, project, gen } = setup()
    let createCalls = 0
    const client: RunningHubClient = {
      upload: async () => ok('api/a.png'),
      createTask: async () => {
        createCalls++
        return ok(`rh-once-${createCalls}`)
      },
      queryTask: async (taskId) => ok({ taskId, status: 'running' }),
      waitFor: async () => err(appError('run', 'TIMEOUT', 'RunningHub 网络错误：fetch failed', { retryable: true })),
      cancel: async () => ok(undefined)
    }
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => Buffer.from([1, 2, 3])
    })
    const summary = await gen.runQueue({ projectPath: project.path, executor: exec, maxAttempts: 3, baseDelayMs: 0 })
    expect(createCalls).toBe(1)
    expect(summary.retried).toBe(0)
    expect(summary.failed).toBe(1)
    const after = gen.list({ projectPath: project.path })[0]!
    expect(after.remoteTaskId).toBe('rh-once-1')
    projects.close({ path: project.path })
  })

  it('视频下载遇瞬时失败自动重试同一 fileUrl，不会重复提交 createTask', async () => {
    const { projects, project, gen } = setup()
    let createCalls = 0
    let dlCalls = 0
    const client: RunningHubClient = {
      upload: async () => ok('api/a.png'),
      createTask: async () => {
        createCalls++
        return ok(`rh-dl-${createCalls}`)
      },
      queryTask: async (taskId) => ok({ taskId, status: 'succeeded', fileUrl: 'https://cdn.example/v.mp4' }),
      waitFor: async (taskId) => ok({ taskId, status: 'succeeded', fileUrl: 'https://cdn.example/v.mp4' }),
      cancel: async () => ok(undefined)
    }
    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      download: async () => {
        dlCalls++
        if (dlCalls === 1) throw new Error('ECONNRESET')
        return Buffer.from([9, 8, 7])
      }
    })
    const summary = await gen.runQueue({ projectPath: project.path, executor: exec, maxAttempts: 3, baseDelayMs: 0 })
    expect(createCalls).toBe(1)
    expect(dlCalls).toBe(2)
    expect(summary.failed).toBe(0)
    expect(gen.list({ projectPath: project.path })[0]?.state).toBe('done')
    projects.close({ path: project.path })
  })

  it('alignDimensionsTo16 自动把奇数/非16倍数参考图尺寸对齐到 16 的倍数，规避 ComfyUI VAE 张量尺寸错配', () => {
    // 段 02 实测踩坑尺寸：2047×1152 与 1330×1773 均含奇数
    expect(alignDimensionsTo16(2047, 1152)).toEqual({ width: 1920, height: 1088, changed: true })
    expect(alignDimensionsTo16(1330, 1773)).toEqual({ width: 1328, height: 1776, changed: true })
    // 已是 16 倍数且 <= 1920 的图保持原尺寸不动
    expect(alignDimensionsTo16(1536, 1536)).toEqual({ width: 1536, height: 1536, changed: false })
  })

  it('工作流仅开放 4 张参考图 / 1 条参考音时，按实际素材数动态新建 LoadImage/LoadAudio 并打开 H3 接口', () => {
    const baseGraph = {
      '2': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '3': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '4': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '5': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '48': { class_type: 'LoadAudio', inputs: { audio: 'a.mp3' } },
      '33': {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: {
          prompt: '',
          'ref_images.ref_image_0': ['2', 0],
          'ref_images.ref_image_1': ['3', 0],
          'ref_images.ref_image_2': ['4', 0],
          'ref_images.ref_image_3': ['5', 0],
          'ref_audios.ref_audio_0': ['48', 0]
        }
      }
    }
    const res = buildPrunedWorkflowGraph({
      baseGraph,
      nodeInfoList: [
        { nodeId: '2', fieldName: 'image', fieldValue: 'img1.jpg' },
        { nodeId: '3', fieldName: 'image', fieldValue: 'img2.jpg' },
        { nodeId: '4', fieldName: 'image', fieldValue: 'img3.jpg' },
        { nodeId: '5', fieldName: 'image', fieldValue: 'img4.jpg' },
        { nodeId: '48', fieldName: 'audio', fieldValue: 'lead-10s.mp3' }
      ],
      imageSlotNodeIds: ['2', '3', '4', '5'],
      audioSlotNodeIds: ['48'],
      usedImageCount: 6,
      usedAudioCount: 2,
      uploadedImageNames: ['img1.jpg', 'img2.jpg', 'img3.jpg', 'img4.jpg', 'img5.jpg', 'img6.jpg'],
      uploadedAudioNames: ['lead-10s.mp3', 'support-5s.mp3']
    })
    const g = JSON.parse(res.workflowJson) as Record<string, { class_type: string; inputs: Record<string, unknown> }>
    expect(res.openedImageNodeIds).toHaveLength(2)
    expect(res.openedAudioNodeIds).toHaveLength(1)
    const img4Ref = g['33']!.inputs['ref_images.ref_image_4'] as [string, number]
    const img5Ref = g['33']!.inputs['ref_images.ref_image_5'] as [string, number]
    const aud1Ref = g['33']!.inputs['ref_audios.ref_audio_1'] as [string, number]
    expect(g[img4Ref[0]]!.class_type).toBe('LoadImage')
    expect(g[img4Ref[0]]!.inputs['image']).toBe('img5.jpg')
    expect(g[img5Ref[0]]!.inputs['image']).toBe('img6.jpg')
    expect(g[aud1Ref[0]]!.class_type).toBe('LoadAudio')
    expect(g[aud1Ref[0]]!.inputs['audio']).toBe('support-5s.mp3')
  })

  it('工作流中 MiniMaxH3SigmaShift 节点编号小于 MiniMaxH3ReferenceToVideo 时，绝不误把 ref_images/ref_audios 接到 SigmaShift 上', () => {
    const baseGraph = {
      '2': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '3': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '4': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '5': { class_type: 'LoadImage', inputs: { image: 'example.png' } },
      '28': { class_type: 'MiniMaxH3SigmaShift', inputs: { shift_audio: 3, shift_video: 12, model: ['27', 0] } },
      '33': {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: {
          prompt: '',
          'ref_images.ref_image_0': ['2', 0],
          'ref_images.ref_image_1': ['3', 0],
          'ref_images.ref_image_2': ['4', 0],
          'ref_images.ref_image_3': ['5', 0],
          'ref_audios.ref_audio_0': ['48', 0]
        }
      },
      '48': { class_type: 'LoadAudio', inputs: { audio: 'a.mp3' } },
      '49': { class_type: 'LoadAudio', inputs: { audio: 'None' } },
      '50': { class_type: 'LoadAudio', inputs: { audio: 'None' } }
    }
    const res = buildPrunedWorkflowGraph({
      baseGraph,
      nodeInfoList: [
        { nodeId: '2', fieldName: 'image', fieldValue: 'img1.jpg' },
        { nodeId: '3', fieldName: 'image', fieldValue: 'img2.jpg' },
        { nodeId: '4', fieldName: 'image', fieldValue: 'img3.jpg' },
        { nodeId: '48', fieldName: 'audio', fieldValue: 'lead-10s.mp3' },
        { nodeId: '49', fieldName: 'audio', fieldValue: 'support-5s.mp3' }
      ],
      imageSlotNodeIds: ['2', '3', '4', '5'],
      audioSlotNodeIds: ['48', '49', '50'],
      usedImageCount: 3,
      usedAudioCount: 2,
      uploadedImageNames: ['img1.jpg', 'img2.jpg', 'img3.jpg'],
      uploadedAudioNames: ['lead-10s.mp3', 'support-5s.mp3']
    })
    const g = JSON.parse(res.workflowJson) as Record<string, { class_type: string; inputs: Record<string, unknown> }>
    // SigmaShift (node 28) 必须完全不受污染
    expect(Object.keys(g['28']!.inputs)).toEqual(['shift_audio', 'shift_video', 'model'])
    // ReferenceToVideo (node 33) 正确打开 ref_audio_1 并裁掉未用的 node 5 和 node 50
    expect(g['33']!.inputs['ref_images.ref_image_0']).toEqual(['2', 0])
    expect(g['33']!.inputs['ref_images.ref_image_2']).toEqual(['4', 0])
    expect(g['33']!.inputs['ref_images.ref_image_3']).toBeUndefined()
    expect(g['33']!.inputs['ref_audios.ref_audio_0']).toEqual(['48', 0])
    expect(g['33']!.inputs['ref_audios.ref_audio_1']).toEqual(['49', 0])
    expect(g['5']).toBeUndefined()
    expect(g['50']).toBeUndefined()
  })

  it('多人对白上传参考音时自动按主角 10s + 配角 5s 裁剪后上传（不改动本地原音频）', async () => {
    const { projects, project, gen } = setup()
    const db = projects.getDb(project.path)!
    const leadAudio = join(project.path, '资产', 'lead.mp3')
    const supAudio = join(project.path, '资产', 'sup.mp3')
    mkdirSync(join(project.path, '资产'), { recursive: true })
    writeFileSync(leadAudio, Buffer.from('lead-audio-raw'))
    writeFileSync(supAudio, Buffer.from('sup-audio-raw'))

    // 工作流带 2 个音槽
    db.prepare('UPDATE workflow_profile SET mapping = ?').run(
      JSON.stringify([
        { nodeId: '33', classType: 'MiniMaxH3ReferenceToVideo', fieldName: 'prompt', mediaType: 'text' },
        { nodeId: '48', classType: 'LoadAudio', fieldName: 'audio', mediaType: 'audio' },
        { nodeId: '49', classType: 'LoadAudio', fieldName: 'audio', mediaType: 'audio' }
      ])
    )
    const firstTask = gen.list({ projectPath: project.path })[0]!
    const reqObj = { ...(firstTask.request ?? {}), audio: { requested: 2, effective: 2, clips: ['资产/lead.mp3', '资产/sup.mp3'] } }
    db.prepare('UPDATE generation SET request = ? WHERE id = ?').run(JSON.stringify(reqObj), firstTask.id)

    const trimCalls: { file: string; maxSec: number }[] = []
    const uploadedAudioBuffers: string[] = []
    const client: RunningHubClient = {
      upload: async () => ok('unused'),
      uploadBuffer: async (_bytes, fileName) => {
        uploadedAudioBuffers.push(fileName)
        return ok(`cloud/${fileName}`)
      },
      createTask: async () => ok('t-dual-audio'),
      queryTask: async (taskId) => ok({ taskId, status: 'succeeded', fileUrl: 'https://x/v.mp4' }),
      waitFor: async (taskId) => ok({ taskId, status: 'succeeded', fileUrl: 'https://x/v.mp4' }),
      cancel: async () => ok(undefined)
    }

    const exec = createRunningHubExecutor(project.path, {
      getDb: (p) => projects.getDb(p),
      client,
      trimAudio: (absPath, maxSec) => {
        trimCalls.push({ file: absPath, maxSec })
        return { bytes: Buffer.from(`trimmed-${maxSec}`), fileName: `${absPath.includes('lead') ? 'lead' : 'sup'}-trim${maxSec}s.mp3`, trimmed: true }
      },
      download: async () => Buffer.from([1, 2, 3])
    })
    const res = await gen.runQueue({ projectPath: project.path, executor: exec })
    expect(res.failed).toBe(0)
    expect(trimCalls).toEqual([
      { file: leadAudio, maxSec: 10 },
      { file: supAudio, maxSec: 5 }
    ])
    expect(uploadedAudioBuffers).toEqual(['lead-trim10s.mp3', 'sup-trim5s.mp3'])
    projects.close({ path: project.path })
  })
})
