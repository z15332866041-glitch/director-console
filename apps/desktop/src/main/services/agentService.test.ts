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

/** 多集夹具：ep1 是项目默认集，ep2/ep3 直接插库（带各自的 script_doc 与段）。 */
function seedMultiEpisodeProject(
  projects: ReturnType<typeof createProjectService>,
  projectPath: string
): { ep1: string; ep2: string; ep3: string } {
  const db = projects.getDb(projectPath)!
  const projectId = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id
  const at = '2026-01-01T00:00:00.000Z'
  const ep1 = (db.prepare('SELECT id FROM episode WHERE no = 1').get() as { id: string }).id
  const setDoc = (episodeId: string, raw: string): void => {
    const structured = JSON.stringify({ raw, scenes: [], stats: { chars: raw.length, scenes: 0 } })
    const existing = db.prepare('SELECT id FROM script_doc WHERE episode_id = ?').get(episodeId) as
      | { id: string }
      | undefined
    if (existing) db.prepare('UPDATE script_doc SET structured = ? WHERE id = ?').run(structured, existing.id)
    else {
      db.prepare(
        'INSERT INTO script_doc (id, project_id, episode_id, src_path, kind, structured) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(`doc-${episodeId}`, projectId, episodeId, '', 'prose', structured)
    }
  }
  const addEpisode = (no: number, title: string, raw: string): string => {
    const id = `ep-${no}`
    db.prepare(
      'INSERT INTO episode (id, project_id, no, title, status, source_path, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, projectId, no, title, 'scripted', null, at, at)
    setDoc(id, raw)
    return id
  }
  setDoc(ep1, '第1集 开端\n第1场 便利店门口')
  const ep2 = addEpisode(2, '第2集 对峙', '第2集 对峙\n第1场 街道')
  const ep3 = addEpisode(3, '第3集 结局', '第3集 结局\n第1场 巷口')

  const segment = db.prepare(
    'INSERT INTO segment (id, project_id, episode_id, no, requested_sec, status, "cast") VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
  segment.run('e1-s1', projectId, ep1, 1, 10, 'pending', JSON.stringify([]))
  segment.run('e1-s2', projectId, ep1, 2, 15, 'pending', JSON.stringify([]))
  segment.run('e2-s1', projectId, ep2, 1, 12, 'pending', JSON.stringify(['asset-2']))
  segment.run('e2-s3', projectId, ep2, 3, 9, 'pending', JSON.stringify([]))
  const shot = db.prepare(
    'INSERT INTO shot (id, segment_id, no, dur_sec, visual, speaker) VALUES (?, ?, ?, ?, ?, ?)'
  )
  shot.run('e1-shot1', 'e1-s1', 1, 5, '小明入画', '小明')
  shot.run('e1-shot2', 'e1-s1', 2, 5, '小明特写', '小明')
  shot.run('e2-shot1', 'e2-s1', 1, 5, '老王入画', '老王')
  db.prepare(
    'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run('asset-2', projectId, 'character', '老王', '[]', JSON.stringify([]), '{}', 'missing')
  return { ep1, ep2, ep3 }
}

describe('agentService 按当前集解析', () => {
  function svcOf(projects: ReturnType<typeof createProjectService>, extra: Record<string, unknown> = {}) {
    return createAgentService({
      getDb: (p: string) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never,
      ...extra
    } as never)
  }

  it('list_segments 默认第 1 集；带集号只返回该集段', async () => {
    const { projects, project } = setup()
    const { ep2 } = seedMultiEpisodeProject(projects, project.path)
    const svc = svcOf(projects)

    const byDefault = await svc.execute({ projectPath: project.path, tool: 'list_segments', args: {} })
    expect(byDefault.summary).toContain('段1')
    expect(byDefault.summary).toContain('段2')
    expect(byDefault.summary).not.toContain('段3')

    const ep2Only = await svc.execute({
      projectPath: project.path,
      tool: 'list_segments',
      args: {},
      episodeId: ep2
    })
    expect(ep2Only.summary).toContain('段1')
    expect(ep2Only.summary).toContain('段3')
    expect(ep2Only.summary).not.toContain('段2')
    projects.close({ path: project.path })
  })

  it('asset_gap / voice_gap / read_script 都按集隔离', async () => {
    const { projects, project } = setup()
    const { ep1, ep2 } = seedMultiEpisodeProject(projects, project.path)
    const svc = svcOf(projects)

    const gap1 = await svc.execute({ projectPath: project.path, tool: 'asset_gap', args: {}, episodeId: ep1 })
    expect(gap1.summary).toContain('段1')
    expect(gap1.summary).toContain('段2')
    expect(gap1.summary).not.toContain('段3')

    const gap2 = await svc.execute({ projectPath: project.path, tool: 'asset_gap', args: {}, episodeId: ep2 })
    expect(gap2.summary).toContain('段1')
    expect(gap2.summary).toContain('参考资产无图：老王')
    expect(gap2.summary).toContain('段3')

    const voice1 = await svc.execute({ projectPath: project.path, tool: 'voice_gap', args: {}, episodeId: ep1 })
    expect(voice1.summary).toContain('小明（2 句）')
    expect(voice1.summary).not.toContain('老王')
    const voice2 = await svc.execute({ projectPath: project.path, tool: 'voice_gap', args: {}, episodeId: ep2 })
    expect(voice2.summary).toContain('老王（1 句）')
    expect(voice2.summary).not.toContain('小明')

    const script1 = await svc.execute({ projectPath: project.path, tool: 'read_script', args: {}, episodeId: ep1 })
    expect(script1.summary).toContain('便利店门口')
    expect(script1.summary).not.toContain('街道')
    const script2 = await svc.execute({ projectPath: project.path, tool: 'read_script', args: {}, episodeId: ep2 })
    expect(script2.summary).toContain('街道')
    expect(script2.summary).not.toContain('便利店门口')
    projects.close({ path: project.path })
  })

  it('project_status 显示当前集并只统计本集段', async () => {
    const { projects, project } = setup()
    const { ep2 } = seedMultiEpisodeProject(projects, project.path)
    const svc = svcOf(projects)

    const def = await svc.execute({ projectPath: project.path, tool: 'project_status', args: {} })
    expect(def.summary).toContain('当前集：第 01 集')
    expect(def.summary).toContain('段数 2')
    const scoped = await svc.execute({ projectPath: project.path, tool: 'project_status', args: {}, episodeId: ep2 })
    expect(scoped.summary).toContain('当前集：第 02 集「第2集 对峙」')
    expect(scoped.summary).toContain('段数 2')
    projects.close({ path: project.path })
  })

  it('chat 把当前集写进系统提示与项目现状', async () => {
    const { projects, project } = setup()
    const { ep2 } = seedMultiEpisodeProject(projects, project.path)
    const captured: { system: string; user: string } = { system: '', user: '' }
    const llm = {
      async complete(req: { system: string; messages: { role: string; content: string }[] }) {
        captured.system = req.system
        captured.user = req.messages[0]?.content ?? ''
        return { ok: true, data: JSON.stringify({ reply: '当前第 2 集', proposal: null, plan: null }) } as never
      }
    } as never
    const svc = svcOf(projects)
    const r = await svc.chat({ projectPath: project.path, message: '当前第几集', llm, episodeId: ep2 })
    expect(r.reply).toBe('当前第 2 集')
    expect(captured.system).toContain('当前集：第 02 集「第2集 对峙」')
    expect(captured.user).toContain('当前集：第 02 集')
    expect(captured.user).toContain('段3')
    expect(captured.user).not.toContain('段2')
    projects.close({ path: project.path })
  })

  it('写工具（抽取/分镜/改写）收到当前集，不传为默认集', async () => {
    const { projects, project } = setup()
    const { ep1, ep2 } = seedMultiEpisodeProject(projects, project.path)
    const seen: string[] = []
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract(input: { episodeId?: string }) {
          seen.push(`extract:${input.episodeId ?? 'default'}`)
          return { characters: [], dialogue: [] } as never
        }
      } as never,
      storyboard: {
        async generate(input: { episodeId?: string }) {
          seen.push(`storyboard:${input.episodeId ?? 'default'}`)
          return { segments: 1 } as never
        }
      } as never,
      prompt: {
        async rewrite(input: { episodeId?: string }) {
          seen.push(`rewrite:${input.episodeId ?? 'default'}`)
          return { no: 1, rev: 1 } as never
        }
      } as never
    })
    await svc.execute({ projectPath: project.path, tool: 'extract_script', args: {}, episodeId: ep2 })
    await svc.execute({ projectPath: project.path, tool: 'generate_storyboard', args: {}, episodeId: ep2 })
    await svc.execute({
      projectPath: project.path,
      tool: 'rewrite_prompt',
      args: { no: 1, instruction: '更克制' },
      episodeId: ep2
    })
    await svc.execute({ projectPath: project.path, tool: 'extract_script', args: {} })
    expect(seen).toEqual([`extract:${ep2}`, `storyboard:${ep2}`, `rewrite:${ep2}`, `extract:${ep1}`])
    projects.close({ path: project.path })
  })

  it('计划每一步都落在当前集', async () => {
    const { projects, project } = setup()
    const { ep2 } = seedMultiEpisodeProject(projects, project.path)
    const seen: string[] = []
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract(input: { episodeId?: string }) {
          seen.push(`extract:${input.episodeId ?? 'default'}`)
          return { characters: [], dialogue: [] } as never
        }
      } as never,
      storyboard: {
        async generate(input: { episodeId?: string }) {
          seen.push(`storyboard:${input.episodeId ?? 'default'}`)
          return { segments: 1 } as never
        }
      } as never,
      prompt: {} as never
    })
    const r = await svc.runPlan({
      projectPath: project.path,
      episodeId: ep2,
      steps: [
        { tool: 'extract_script', args: {}, reason: '抽取' },
        { tool: 'generate_storyboard', args: {}, reason: '分镜' }
      ]
    })
    expect(r.completed).toBe(true)
    expect(seen).toEqual([`extract:${ep2}`, `storyboard:${ep2}`])
    projects.close({ path: project.path })
  })

  it('generate_image / generate_video 把当前集透传给生成通道', async () => {
    const { projects, project } = setup()
    const { ep2 } = seedMultiEpisodeProject(projects, project.path)
    const imageCalls: { episodeId?: string; segmentNo?: number }[] = []
    const videoCalls: { episodeId?: string; segmentFrom: number; segmentTo: number }[] = []
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never,
      image: {
        async generate(input: { episodeId?: string; segmentNo?: number }) {
          imageCalls.push({ episodeId: input.episodeId, segmentNo: input.segmentNo })
          return { path: '资产/generated/x.png' }
        }
      },
      videoRun: async (_p, args) => {
        videoCalls.push(args)
        return { processed: 1, failed: 0 }
      }
    })
    svc.grantPaid({ projectPath: project.path, mode: 'times', times: 4 })
    await svc.execute({
      projectPath: project.path,
      tool: 'generate_image',
      args: { prompt: '一只猫', segmentNo: 1 },
      episodeId: ep2
    })
    await svc.execute({
      projectPath: project.path,
      tool: 'generate_video',
      args: { segmentFrom: 1, segmentTo: 1 },
      episodeId: ep2
    })
    expect(imageCalls).toEqual([{ episodeId: ep2, segmentNo: 1 }])
    expect(videoCalls).toEqual([{ episodeId: ep2, segmentFrom: 1, segmentTo: 1 }])
    projects.close({ path: project.path })
  })

  it('显式传了不存在的集直接报错，不落回默认集', async () => {
    const { projects, project } = setup()
    seedMultiEpisodeProject(projects, project.path)
    const svc = svcOf(projects)
    await expect(
      svc.execute({ projectPath: project.path, tool: 'list_segments', args: {}, episodeId: 'no-such-episode' })
    ).rejects.toThrowError(/找不到该集/)
    await expect(
      svc.runPlan({ projectPath: project.path, steps: [{ tool: 'asset_gap', args: {}, reason: '查' }], episodeId: 'nope' })
    ).rejects.toThrowError(/找不到该集/)
    projects.close({ path: project.path })
  })
})
