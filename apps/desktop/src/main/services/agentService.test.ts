import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { appError } from '@dc/contracts'
import { createProjectService } from './projectService'
import { createAgentService } from './agentService'
import type { AgentService } from './agentService'
import type { LlmLike } from './scriptService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-agent-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project }
}

const fakeLlm = (json: string): LlmLike => ({
  async complete() {
    return { ok: true, data: json } as never
  },
  async completeJson(_req, parse) {
    return { ok: true, data: parse(JSON.parse(json)) } as never
  }
})

/** 造一个同时存在「缺图段」「缺样本角色」「NPC 角色」的项目 */
function seedGapProject(projects: ReturnType<typeof createProjectService>, projectPath: string): void {
  const db = projects.getDb(projectPath)!
  const projectId = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  const segment = db.prepare(
    'INSERT INTO segment (id, project_id, no, requested_sec, status, "cast") VALUES (?, ?, ?, ?, ?, ?)'
  )
  segment.run('seg-1', projectId, 1, 10, 'pending', JSON.stringify([]))
  segment.run('seg-2', projectId, 2, 15, 'pending', JSON.stringify(['asset-1']))
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('asset-1', projectId, 'character', '甲', '[]', JSON.stringify([]), '{}', 'missing')
  const shot = db.prepare('INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker) VALUES (?, ?, ?, ?, ?, ?)')
  shot.run('shot-1', 'seg-1', 1, 5, '甲入画', '甲')
  shot.run('shot-2', 'seg-1', 2, 5, '甲特写', '甲')
  shot.run('shot-3', 'seg-2', 1, 5, '乙入画', '乙')
  shot.run('shot-4', 'seg-2', 2, 5, '丙入画', '丙')
  db.prepare('INSERT INTO character (id, project_id, name, aliases, importance) VALUES (?, ?, ?, ?, ?)').run(
    'char-1',
    projectId,
    '乙',
    '[]',
    'npc'
  )
  db.prepare(
    'INSERT INTO voice_profile (id, project_id, character_id, priority, is_lead, sample_path, duration_s, source, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('voice-1', projectId, '丙', 1, 1, '资产/音色/丙.wav', 5, 'man.nav', null)
}

describe('agentService', () => {
  it('returns reply and proposal from LLM JSON', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never,
      llmFor: () => fakeLlm('x')
    })
    const r = await svc.chat({
      projectPath: project.path,
      message: '帮我抽取剧本',
      llm: fakeLlm('```json\n{"reply":"可以，先抽取","proposal":{"tool":"extract_script","args":{},"reason":"剧本已导入"}}\n```')
    })
    expect(r.reply).toBe('可以，先抽取')
    expect(r.proposal?.tool).toBe('extract_script')
    expect(svc.history({ projectPath: project.path })).toHaveLength(2)
    projects.close({ path: project.path })
  })

  it('executes extract_script through injected service', async () => {
    const { projects, project } = setup()
    let called = 0
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract() {
          called++
          return { characters: [{ name: 'a' }], dialogue: [{ id: 'd1' }] } as never
        }
      } as never,
      storyboard: {} as never,
      prompt: {} as never,
      llmFor: () => fakeLlm('x')
    })
    const r = await svc.execute({ projectPath: project.path, tool: 'extract_script', args: {} })
    expect(called).toBe(1)
    expect(r.summary).toContain('抽取完成')
    projects.close({ path: project.path })
  })

  it('rejects unknown tool', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never
    })
    await expect(svc.execute({ projectPath: project.path, tool: 'rm_rf', args: {} })).rejects.toThrowError(/未知工具/)
    projects.close({ path: project.path })
  })
})

describe('agentService 付费授权', () => {
  it('blocks paid tool without authorization', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never,
      image: { async generate() { return { path: '资产/generated/x.png' } } }
    })
    await expect(
      svc.execute({ projectPath: project.path, tool: 'generate_image', args: { prompt: '一只猫' } })
    ).rejects.toThrowError(/授权/)
    projects.close({ path: project.path })
  })

  it('runs paid tool after single authorization and consumes it', async () => {
    const { projects, project } = setup()
    let calls = 0
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never,
      image: {
        async generate() {
          calls++
          return { path: '资产/generated/x.png' }
        }
      }
    })
    expect(svc.paidAuth({ projectPath: project.path }).mode).toBe('none')
    svc.grantPaid({ projectPath: project.path, mode: 'once' })
    const r = await svc.execute({ projectPath: project.path, tool: 'generate_image', args: { prompt: '一只猫' } })
    expect(r.summary).toContain('已生成图片')
    expect(calls).toBe(1)
    expect(svc.paidAuth({ projectPath: project.path }).mode).toBe('none')
    projects.close({ path: project.path })
  })

  it('counts down multi authorization', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never,
      image: { async generate() { return { path: 'a.png' } } }
    })
    svc.grantPaid({ projectPath: project.path, mode: 'times', times: 2 })
    await svc.execute({ projectPath: project.path, tool: 'generate_image', args: { prompt: 'a' } })
    expect(svc.paidAuth({ projectPath: project.path })).toEqual({ mode: 'times', remaining: 1 })
    await svc.execute({ projectPath: project.path, tool: 'generate_image', args: { prompt: 'b' } })
    expect(svc.paidAuth({ projectPath: project.path }).mode).toBe('none')
    projects.close({ path: project.path })
  })
})

describe('agentService 计划执行', () => {
  it('reports step index/total and all-done state', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract() {
          return { characters: [{ name: 'a' }], dialogue: [] } as never
        }
      } as never,
      storyboard: {
        async generate() {
          return { segments: 2 } as never
        }
      } as never,
      prompt: {} as never
    })
    const r = await svc.runPlan({
      projectPath: project.path,
      steps: [
        { tool: 'extract_script', args: {}, reason: '抽取' },
        { tool: 'generate_storyboard', args: {}, reason: '分镜' }
      ]
    })
    expect(r.runId).toBeTruthy()
    expect(r.stopped).toBe(false)
    expect(r.completed).toBe(true)
    expect(r.results.map((x) => `${x.index}/${x.total}:${x.state}`)).toEqual(['1/2:done', '2/2:done'])
    expect(r.results[1]!.summary).toContain('分镜完成')
    expect(r.summary).toContain('2/2 generate_storyboard')
    projects.close({ path: project.path })
  })

  it('turns appError into a readable failure summary', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract() {
          throw appError('run', 'PROVIDER_ERROR', '模型超时')
        }
      } as never,
      storyboard: {} as never,
      prompt: {} as never
    })
    const r = await svc.runPlan({
      projectPath: project.path,
      steps: [
        { tool: 'extract_script', args: {}, reason: '抽取' },
        { tool: 'generate_storyboard', args: {}, reason: '分镜' }
      ]
    })
    expect(r.results).toHaveLength(1)
    expect(r.results[0]).toMatchObject({ index: 1, total: 2, tool: 'extract_script', ok: false, state: 'failed' })
    expect(r.results[0]!.summary).toContain('模型超时')
    expect(r.results[0]!.summary).toContain('PROVIDER_ERROR')
    expect(r.results[0]!.summary).not.toContain('[object Object]')
    expect(r.completed).toBe(false)
    expect(r.summary).toContain('计划中断')
    projects.close({ path: project.path })
  })

  it('stops before remaining steps when 停止 is sent through chat', async () => {
    const { projects, project } = setup()
    let storyboardCalls = 0
    const svc: AgentService = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract() {
          const stop = await svc.chat({ projectPath: project.path, message: '停止', llm: {} as never })
          expect(stop.reply).toContain('已停止')
          return { characters: [], dialogue: [] } as never
        }
      } as never,
      storyboard: {
        async generate() {
          storyboardCalls++
          return { segments: 1 } as never
        }
      } as never,
      prompt: {} as never
    })
    const r = await svc.runPlan({
      projectPath: project.path,
      steps: [
        { tool: 'extract_script', args: {}, reason: '抽取' },
        { tool: 'generate_storyboard', args: {}, reason: '分镜' },
        { tool: 'rewrite_prompt', args: { no: 1, instruction: '更冷一点' }, reason: '改写' }
      ]
    })
    expect(r.stopped).toBe(true)
    expect(r.completed).toBe(false)
    expect(storyboardCalls).toBe(0)
    expect(r.results.map((x) => x.state)).toEqual(['done', 'skipped', 'skipped'])
    expect(r.results[2]).toMatchObject({ index: 3, total: 3, summary: '已停止，未执行' })
    expect(r.summary).toContain('计划已停止')
    projects.close({ path: project.path })
  })

  it('skips every step when stopped before the run starts', async () => {
    const { projects, project } = setup()
    let extractCalls = 0
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract() {
          extractCalls++
          return { characters: [], dialogue: [] } as never
        }
      } as never,
      storyboard: {} as never,
      prompt: {} as never
    })
    expect(svc.cancelPlan({ projectPath: project.path, runId: 'run-early' })).toEqual({ cancelled: true })
    const r = await svc.runPlan({
      projectPath: project.path,
      runId: 'run-early',
      steps: [
        { tool: 'extract_script', args: {}, reason: '抽取' },
        { tool: 'generate_storyboard', args: {}, reason: '分镜' }
      ]
    })
    expect(r.stopped).toBe(true)
    expect(extractCalls).toBe(0)
    expect(r.results.map((x) => x.state)).toEqual(['skipped', 'skipped'])
    expect(r.results[0]).toMatchObject({ index: 1, total: 2 })
    projects.close({ path: project.path })
  })
})

describe('agentService 缺图与缺音色检查', () => {
  it('exposes gap checks as read-only tools and in project_status', async () => {
    const { projects, project } = setup()
    seedGapProject(projects, project.path)
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never
    })

    const asset = await svc.execute({ projectPath: project.path, tool: 'asset_gap', args: {} })
    expect(asset.summary).toContain('段1')
    expect(asset.summary).toContain('未绑定参考图')
    expect(asset.summary).toContain('段2')
    expect(asset.summary).toContain('参考资产无图：甲')

    const onlySeg2 = await svc.execute({ projectPath: project.path, tool: 'asset_gap', args: { segmentNo: 2 } })
    expect(onlySeg2.summary).toContain('段2')
    expect(onlySeg2.summary).not.toContain('段1')

    const voice = await svc.execute({ projectPath: project.path, tool: 'voice_gap', args: {} })
    expect(voice.summary).toContain('甲（2 句）')
    expect(voice.summary).toContain('NPC 不分配')
    expect(voice.summary).toContain('乙')
    expect(voice.summary).not.toContain('丙')

    const status = await svc.execute({ projectPath: project.path, tool: 'project_status', args: {} })
    expect(status.summary).toContain('缺图段')
    expect(status.summary).toContain('缺样本角色')
    expect(status.summary).toContain('甲（2 句）')
    projects.close({ path: project.path })
  })

  it('runs read-only inspection steps inside a plan', async () => {
    const { projects, project } = setup()
    seedGapProject(projects, project.path)
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never
    })
    const r = await svc.runPlan({
      projectPath: project.path,
      steps: [
        { tool: 'asset_gap', args: {}, reason: '先查缺图' },
        { tool: 'voice_gap', args: {}, reason: '再查缺音色' }
      ]
    })
    expect(r.completed).toBe(true)
    expect(r.results[0]!.summary).toContain('缺图段')
    expect(r.results[1]!.summary).toContain('缺样本角色')
    projects.close({ path: project.path })
  })

  it('answers a stop command without calling the LLM', async () => {
    const { projects, project } = setup()
    let llmCalls = 0
    const llm = {
      async complete() {
        llmCalls++
        return { ok: true, data: '{}' } as never
      }
    } as never
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never
    })
    const r = await svc.chat({ projectPath: project.path, message: '停止', llm })
    expect(llmCalls).toBe(0)
    expect(r.reply).toContain('没有正在执行的计划')
    expect(svc.history({ projectPath: project.path })).toHaveLength(2)
    projects.close({ path: project.path })
  })
})
