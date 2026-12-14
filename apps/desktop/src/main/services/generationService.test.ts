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
  // 真实项目至少有 1 条工作流档案；没有档案时 enqueue 会被前置校验拦下（另有专门用例覆盖）
  db.prepare(
    "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping) VALUES ('wf-default', 'h3-1pass-9img', 'runninghub', '2117137894283505665', 'derive', '[]')"
  ).run()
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

  it('失败时把平台任务号与上游原始响应落库', async () => {
    const { projects, project, gen } = await setup()
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const r = await gen.runQueue({
      projectPath: project.path,
      executor: async () => ({
        ok: false,
        code: 'PROVIDER_ERROR',
        message: '平台返回错误',
        remoteTaskId: '2122235635057250305',
        rawError: '{"taskId":"2122235635057250305","code":805,"msg":"node failed"}'
      })
    })
    expect(r.failed).toBe(1)
    const row = gen.list({ projectPath: project.path })[0]
    expect(row?.state).toBe('failed')
    expect(row?.remoteTaskId).toBe('2122235635057250305')
    expect(row?.rawError).toContain('node failed')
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

  it('重试历史任务时补绑工作流档案（否则永远提交不到 RunningHub）', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const db = projects.getDb(project.path)!
    // 模拟 0.2.6 之前建的历史行：档案为 NULL
    db.prepare('UPDATE generation SET workflow_profile_id = NULL WHERE id = ?').run(t.id)
    await gen.runQueue({
      projectPath: project.path,
      executor: async () => ({ ok: false, code: 'VALIDATION', message: '任务没有绑定工作流档案' })
    })
    gen.retry({ projectPath: project.path, id: t.id })
    const row = gen.list({ projectPath: project.path })[0]
    expect(row?.state).toBe('queued')
    expect(row?.profileId).toBe('wf-default')
    expect(row?.errorMessage ?? null).toBeNull()
    projects.close({ path: project.path })
  })

  it('重跑历史任务时同样补绑工作流档案', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const db = projects.getDb(project.path)!
    db.prepare('UPDATE generation SET workflow_profile_id = NULL WHERE id = ?').run(t.id)
    const again = gen.rerun({ projectPath: project.path, id: t.id })
    expect(again.profileId).toBe('wf-default')
    projects.close({ path: project.path })
  })

  it('打开项目时把历史任务补绑到唯一档案', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    const db = projects.getDb(project.path)!
    db.prepare('UPDATE generation SET workflow_profile_id = NULL WHERE id = ?').run(t.id)
    gen.recover({ projectPath: project.path })
    expect(gen.list({ projectPath: project.path })[0]?.profileId).toBe('wf-default')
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

  it('剥离分镜图镜头后：段 shotList 少一镜、段时长缩短', async () => {
    const { projects, project } = await setup()
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    db.prepare(
      'INSERT INTO shot (id, segment_id, no, dur_sec, size, camera, visual, line, speaker, line_kind, sound) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('shot-b', seg.id, 2, 3.5, '近景', '推', '小明推门', null, null, null, null)

    const board = createStoryboardService({ getDb: (p) => projects.getDb(p) })
    const before = board.get({ projectPath: project.path }).segments[0]!
    const now = new Date().toISOString()
    db.prepare(
      'INSERT INTO shot_board (id, project_id, shot_id, segment_id, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run('b-shot-b', pid, 'shot-b', seg.id, 1, now, now)

    const after = board.get({ projectPath: project.path }).segments[0]!
    expect(after.strippedShots).toBe(1)
    expect(after.timing.contentSec).toBeLessThan(before.timing.contentSec)
    expect(after.timing.requestedSec).toBeLessThan(before.timing.requestedSec)
    expect(after.shots.find((shot) => shot.id === 'shot-b')?.boardEnabled).toBe(true)
    expect(after.shots).toHaveLength(2)

    const genWithRefs = createGenerationService({
      getDb: (p) => projects.getDb(p),
      referencesFor: () => ['资产/scene/客厅.png']
    })
    const task = genWithRefs.enqueue({ projectPath: project.path, segmentNo: 1, prompt: '整段提示词' })
    expect(String(task.request?.['shotList'] ?? '')).not.toContain('小明推门')
    expect((task.request?.['segmentTiming'] as { contentSec: number }).contentSec).toBeLessThan(
      before.timing.contentSec
    )
    expect((task.request?.['segmentTiming'] as { excludedShots: number }).excludedShots).toBe(1)
    // 段的参考图不受影响：仍按整段场景解析
    expect(task.request?.['references']).toEqual(['资产/scene/客厅.png'])
    projects.close({ path: project.path })
  })

  it('段内全部镜头被剥离时拒绝整段生成，并给中文提示', async () => {
    const { projects, project, gen } = await setup()
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    const shots = db.prepare('SELECT id FROM shot WHERE segment_id = ?').all(seg.id) as { id: string }[]
    const now = new Date().toISOString()
    for (const [index, shot] of shots.entries()) {
      db.prepare(
        'INSERT INTO shot_board (id, project_id, shot_id, segment_id, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(`b-all-${index}`, pid, shot.id, seg.id, 1, now, now)
    }
    expect(() => gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })).toThrowError(
      /本段所有镜头已改为分镜图单独生成，请用「生成分镜镜头」/
    )
    projects.close({ path: project.path })
  })

  it('startShot：参考图顺序为分镜图优先，提示词带首帧说明', async () => {
    const { projects, project, gen } = await setup()
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    const shot = db.prepare('SELECT id, no, dur_sec FROM shot WHERE segment_id = ? ORDER BY no LIMIT 1').get(seg.id) as {
      id: string
      no: number
      dur_sec: number
    }
    const propPath = '资产/prop/搪瓷缸.png'
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'asset-prop',
      pid,
      'prop',
      '搪瓷缸',
      '[]',
      JSON.stringify([{ path: propPath, sha256: '0'.repeat(64), bytes: 5 }]),
      JSON.stringify({ prompt: '搪瓷缸' }),
      'ready'
    )
    const picked = '资产/分镜/pick-shot.png'
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO shot_board (id, project_id, shot_id, segment_id, enabled, prompt, ref_asset_ids, candidates, picked_path, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'b-start-shot',
      pid,
      shot.id,
      seg.id,
      1,
      '午后客厅',
      JSON.stringify(['asset-prop']),
      JSON.stringify([{ path: picked, createdAt: now }]),
      picked,
      now,
      now
    )

    const task = gen.startShot({ projectPath: project.path, shotId: shot.id })
    expect(task.request?.['references']).toEqual([picked, propPath])
    expect(String(task.request?.['prompt'] ?? '')).toContain('首帧为 @图片1 的分镜图，画面从这一帧开始延续')
    expect(String(task.request?.['prompt'] ?? '')).toContain('0.0–')
    expect(task.request?.['durationSec']).toBe(Number(shot.dur_sec))
    // 单镜头任务不出现在段任务列表里
    expect(gen.list({ projectPath: project.path })).toHaveLength(0)
    // 单镜头任务仍可被队列消费，并按集/镜号落盘由执行器负责
    const run = await gen.runQueue({
      projectPath: project.path,
      executor: async (args) => {
        expect(args.shot?.id).toBe(shot.id)
        expect(args.shot?.no).toBe(shot.no)
        return { ok: true, file: '生成/第01集/分镜/段01-镜1-V1.mp4' }
      }
    })
    expect(run.processed).toBe(1)
    expect(gen.list({ projectPath: project.path })).toHaveLength(0)
    projects.close({ path: project.path })
  })

  it('promptDrift：没有历史任务时不提示「没改过」', async () => {
    const { projects, project, gen } = await setup()
    const d = gen.promptDrift({ projectPath: project.path, segmentNo: 1 })
    expect(d.hasPrevious).toBe(false)
    expect(d.changed).toBe(true)
    projects.close({ path: project.path })
  })

  it('promptDrift：提示词与上一版相同 → changed=false（提示先去改）；改过 → true', async () => {
    const { projects, project, gen } = await setup()
    const db = projects.getDb(project.path)!
    const segId = (db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }).id
    const insertRev = (rev: number, text: string): void => {
      db.prepare(
        'INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(`rev-${rev}`, segId, rev, text, 'k', 'minimax-h3', '2026-11', 'render')
    }

    insertRev(1, '第一版正文')
    gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: '第一版正文' })
    expect(gen.promptDrift({ projectPath: project.path, segmentNo: 1 })).toMatchObject({
      hasPrevious: true,
      changed: false,
      lastVersion: 1,
      currentRev: 1
    })

    // 只「重新渲染」不编辑：内容没变，仍应判为「没改过」（rev 编号变了不算改动）
    insertRev(2, '第一版正文')
    expect(gen.promptDrift({ projectPath: project.path, segmentNo: 1 })).toMatchObject({ changed: false, currentRev: 2 })

    // 真的改了正文 → 判为已改，可直接重跑
    insertRev(3, '第二版正文（已改）')
    expect(gen.promptDrift({ projectPath: project.path, segmentNo: 1 })).toMatchObject({ changed: true, currentRev: 3 })
    projects.close({ path: project.path })
  })

  it('promptDrift：旧任务没记 promptRev 时按正文指纹比较（忽略 @图片 清单行差异）', async () => {
    const { projects, project, gen } = await setup()
    const db = projects.getDb(project.path)!
    const segId = (db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }).id
    db.prepare(
      'INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run('rev-1', segId, 1, '约束块\n\n@图片1 = 场景「客厅」\n正文A', 'k', 'minimax-h3', '2026-11', 'render')
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: '约束块\n\n@图片1 = 场景「客厅」\n正文A' })
    // 模拟旧版任务：request 里没有 promptRev，且 @图片 行被真实 manifest 重写过
    db.prepare('UPDATE generation SET request = ? WHERE id = ?').run(
      JSON.stringify({ prompt: '约束块\n\n@图片1 = 场景「客厅」（实测清单）\n正文A' }),
      t.id
    )
    expect(gen.promptDrift({ projectPath: project.path, segmentNo: 1 }).changed).toBe(false)
    db.prepare('UPDATE generation SET request = ? WHERE id = ?').run(JSON.stringify({ prompt: '约束块\n\n正文A 变了' }), t.id)
    expect(gen.promptDrift({ projectPath: project.path, segmentNo: 1 }).changed).toBe(true)
    projects.close({ path: project.path })
  })

  it('没有工作流档案时直接拦下，并提示去哪导入（而不是让任务静默失败）', async () => {
    const { projects, project, gen } = await setup()
    const db = projects.getDb(project.path)!
    db.prepare('DELETE FROM workflow_profile').run()
    expect(() => gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })).toThrowError(
      /还没有工作流档案/
    )
    expect(gen.list({ projectPath: project.path })).toHaveLength(0)
    projects.close({ path: project.path })
  })

  it('只有一个档案时不用手选，自动绑定（避免下拉没选就提交失败）', async () => {
    const { projects, project, gen } = await setup()
    const t = gen.enqueue({ projectPath: project.path, segmentNo: 1, prompt: 'p' })
    expect(t.profileId).toBe('wf-default')
    projects.close({ path: project.path })
  })

  it('startShot 自动解析唯一工作流档案，且无档案时拦下；promptDrift 忽略单镜头记录', async () => {
    const { projects, project, gen } = await setup()
    const db = projects.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
    const seg = db.prepare('SELECT id FROM segment WHERE no = 1').get() as { id: string }
    const shot = db.prepare('SELECT id FROM shot WHERE segment_id = ? ORDER BY no LIMIT 1').get(seg.id) as { id: string }
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO shot_board (id, project_id, shot_id, segment_id, enabled, prompt, ref_asset_ids, candidates, picked_path, created_at, updated_at)
       VALUES ('b-prof', ?, ?, ?, 1, '午后客厅', '[]', ?, '资产/分镜/p.png', ?, ?)`
    ).run(pid, shot.id, seg.id, JSON.stringify([{ path: '资产/分镜/p.png', createdAt: now }]), now, now)

    // 不传 profileId 时应自动解析唯一档案
    const task = gen.startShot({ projectPath: project.path, shotId: shot.id })
    expect(task.profileId).toBe('wf-default')

    // 单镜头任务不触发 promptDrift 的「已有上一版整段任务」判定
    db.prepare(
      'INSERT INTO prompt_rev (id, segment_id, rev, text, skill_id, style_id, style_version, created_by) VALUES (?, ?, 1, ?, ?, ?, ?, ?)'
    ).run('rev-drift-1', seg.id, '整段提示词', 'k', 'minimax-h3', '2026-11', 'render')
    expect(gen.promptDrift({ projectPath: project.path, segmentNo: 1 }).hasPrevious).toBe(false)

    // 没有工作流档案时 startShot 直接报错拦下
    db.prepare('DELETE FROM workflow_profile').run()
    expect(() => gen.startShot({ projectPath: project.path, shotId: shot.id })).toThrowError(/还没有工作流档案/)
    projects.close({ path: project.path })
  })
})
