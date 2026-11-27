import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createEpisodeService } from './episodeService'
import { createStoryboardService } from './storyboardService'
import { createPromptService } from './promptService'
import { createGenerationService } from './generationService'
import { createApprovalService } from './approvalService'
import { createAssetService } from './assetService'

const templatesDir = join(process.cwd(), '..', '..', 'templates', 'styles')

const THREE_EPISODES = [
  '第1集 开端',
  '第1场 客厅 · 夜 · 内',
  '小明：走。',
  '第2集 对峙',
  '第1场 客厅 · 夜 · 内',
  '老王：别走。',
  '第3集 结局',
  '第1场 客厅 · 夜 · 内',
  '小明：结束了。'
].join('\n')

const shot = (n: number, durSec: number) => ({ sceneIndex: 1, visual: `镜头${n}`, durSec })

const extractionLlm = {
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

const boardLlm = {
  completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
    ok: true,
    data: parse({ shots: [shot(1, 5), shot(2, 4), shot(3, 6)], notes: [] })
  })
}

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-per-ep-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '一部剧多集', path: join(root, 'proj') }).project

  // 真实项目至少有 1 条工作流档案；没有档案 enqueue 会被前置校验拦下（另有专门用例覆盖）
  const db0 = projects.getDb(project.path)!
  db0.prepare(
    "INSERT INTO workflow_profile (id, name, provider, workflow_id, slot_policy, mapping) VALUES ('wf-test', 'h3-9img', 'runninghub', '2117137894283505665', 'derive', '[]')"
  ).run()
  const deps = { getDb: (p: string) => projects.getDb(p) }
  const script = createScriptService(deps)
  const episodes = createEpisodeService(deps)
  const board = createStoryboardService(deps)
  const prompts = createPromptService({ ...deps, templatesDir })
  const generation = createGenerationService(deps)
  const approval = createApprovalService(deps)
  const assets = createAssetService(deps)

  const src = join(root, '三集.txt')
  writeFileSync(src, THREE_EPISODES, 'utf-8')
  const preview = await script.importScript({ projectPath: project.path, sourcePath: src })
  const confirmed = script.importEpisodesConfirm({
    projectPath: project.path,
    episodes: preview.episodes.map((e) => ({ no: e.no, title: e.title, text: e.text })),
    sourcePath: src
  })
  const ids = confirmed.episodes.map((e) => e.id)
  for (const id of ids) {
    await script.extract({ projectPath: project.path, episodeId: id, llm: extractionLlm })
  }
  return {
    root,
    projects,
    project,
    db: projects.getDb(project.path)!,
    episodeIds: ids,
    script,
    episodes,
    board,
    prompts,
    generation,
    approval,
    assets
  }
}

function segmentRows(db: DatabaseSync, episodeId: string) {
  return db
    .prepare('SELECT id, no, episode_id, scene FROM segment WHERE episode_id = ? ORDER BY no')
    .all(episodeId) as { id: string; no: number; episode_id: string; scene: string }[]
}

describe('按集写入：分镜/提示词/生成/审批都限定在本集', () => {
  it('每集分镜段号各自从 1 开始，互不冲突，生成一集不影响其他集', async () => {
    const { projects, project, db, episodeIds, board } = await setup()
    const [ep1, ep2, ep3] = episodeIds as [string, string, string]

    for (const id of [ep1, ep2, ep3]) {
      await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: id })
    }

    for (const id of [ep1, ep2, ep3]) {
      const rows = segmentRows(db, id)
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.map((r) => r.no)).toEqual(rows.map((_, i) => i + 1))
      expect(rows.every((r) => r.episode_id === id)).toBe(true)
      expect(rows.every((r) => r.scene === '客厅')).toBe(true)
    }

    // 跨集合计 3 套段号，互不覆盖
    const all = db.prepare('SELECT episode_id, no FROM segment ORDER BY episode_id, no').all() as {
      episode_id: string
      no: number
    }[]
    expect(new Set(all.map((r) => r.episode_id)).size).toBe(3)
    expect(all.filter((r) => r.no === 1)).toHaveLength(3)
    expect(all).toHaveLength(segmentRows(db, ep1).length * 3)

    // 再生成第 1 集：第 2/3 集分镜不能被清掉
    const before = { ep2: segmentRows(db, ep2).map((r) => r.id), ep3: segmentRows(db, ep3).map((r) => r.id) }
    await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: ep1 })
    expect(segmentRows(db, ep2).map((r) => r.id)).toEqual(before.ep2)
    expect(segmentRows(db, ep3).map((r) => r.id)).toEqual(before.ep3)

    // 按集读取只返回本集
    const view = board.get({ projectPath: project.path, episodeId: ep2 })
    expect(view.segments.map((s) => s.no)).toEqual(segmentRows(db, ep2).map((r) => r.no))
    projects.close({ path: project.path })
  })

  it('手改分镜只替换本集段', async () => {
    const { projects, project, db, episodeIds, board } = await setup()
    const [ep1, ep2, ep3] = episodeIds as [string, string, string]
    for (const id of [ep1, ep2, ep3]) {
      await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: id })
    }
    const ep1Before = segmentRows(db, ep1).map((r) => r.id)
    const ep3Before = segmentRows(db, ep3).map((r) => r.id)

    const saved = board.save({
      projectPath: project.path,
      episodeId: ep2,
      shots: [
        { sceneIndex: 1, visual: '改过的镜头', durSec: 6 },
        { sceneIndex: 1, visual: '第二镜', durSec: 3 }
      ]
    })
    expect(saved.shots).toBe(2)
    expect(segmentRows(db, ep2).length).toBeGreaterThan(0)
    expect(segmentRows(db, ep1).map((r) => r.id)).toEqual(ep1Before)
    expect(segmentRows(db, ep3).map((r) => r.id)).toEqual(ep3Before)

    const view = board.get({ projectPath: project.path, episodeId: ep2 })
    expect(view.segments.flatMap((s) => s.shots).map((s) => s.visual)).toEqual(['改过的镜头', '第二镜'])
    projects.close({ path: project.path })
  })

  it('锁版只锁本集，其他集仍可继续生成', async () => {
    const { projects, project, db, episodeIds, board } = await setup()
    const [ep1, ep2] = episodeIds as [string, string, string]
    await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: ep1 })
    await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: ep2 })

    board.lock({ projectPath: project.path, episodeId: ep1 })
    const statusOf = (id: string) =>
      db.prepare('SELECT DISTINCT status FROM segment WHERE episode_id = ?').all(id) as { status: string }[]
    expect(statusOf(ep1).map((r) => r.status)).toEqual(['locked'])
    expect(statusOf(ep2).map((r) => r.status)).toEqual(['pending'])

    // 第 2 集没被锁，能继续生成；第 1 集被锁住
    await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: ep2 })
    await expect(
      board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: ep1 })
    ).rejects.toThrow(/已锁版/)
    projects.close({ path: project.path })
  })

  it('提示词渲染/手改按集落库，默认集仍是扁平路径', async () => {
    const { projects, project, db, episodeIds, board, prompts } = await setup()
    const [ep1, ep2] = episodeIds as [string, string, string]
    for (const id of [ep1, ep2]) {
      await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: id })
    }

    const ep2Render = prompts.render({ projectPath: project.path, episodeId: ep2, styleId: 'minimax-h3' })
    expect(ep2Render.files[0]).toContain(join('提示词', '第02集', '段-001.md'))
    const ep1Render = prompts.render({ projectPath: project.path, styleId: 'minimax-h3' })
    expect(ep1Render.files[0]).toContain(join('提示词', '段-001.md'))
    expect(ep1Render.files[0]).not.toContain('第01集')

    // 两集各有一份提示词版本，且指向各自的段
    const ep1Seg = segmentRows(db, ep1)[0]!
    const ep2Seg = segmentRows(db, ep2)[0]!
    const revsOf = (segmentId: string) =>
      db.prepare('SELECT rev, text FROM prompt_rev WHERE segment_id = ? ORDER BY rev').all(segmentId) as {
        rev: number
        text: string
      }[]
    expect(revsOf(ep1Seg.id)).toHaveLength(1)
    expect(revsOf(ep2Seg.id)).toHaveLength(1)

    // 改第 2 集提示词：只新增第 2 集版本
    prompts.save({ projectPath: project.path, episodeId: ep2, no: 1, text: '第2集手改提示词' })
    expect(revsOf(ep2Seg.id).map((r) => r.text)).toEqual([revsOf(ep2Seg.id)[0]!.text, '第2集手改提示词'])
    expect(revsOf(ep1Seg.id)).toHaveLength(1)

    // 不传 episodeId 改提示词 → 落到默认集（第 1 集）
    prompts.save({ projectPath: project.path, no: 1, text: '第1集手改提示词' })
    expect(revsOf(ep1Seg.id)).toHaveLength(2)
    expect(revsOf(ep1Seg.id)[1]!.text).toBe('第1集手改提示词')
    expect(revsOf(ep2Seg.id)).toHaveLength(2)

    const list2 = prompts.list({ projectPath: project.path, episodeId: ep2 })
    expect(list2[0]?.text).toBe('第2集手改提示词')
    projects.close({ path: project.path })
  })

  it('生成任务的 episode_id 跟段走，审批只作用于本集段', async () => {
    const { root, projects, project, db, episodeIds, board, generation, approval, assets } = await setup()
    const [ep1, ep2] = episodeIds as [string, string, string]
    for (const id of [ep1, ep2]) {
      await board.generate({ projectPath: project.path, llm: boardLlm, mode: 'all', episodeId: id })
    }

    // 场景图：两集的段都叫「客厅」，资产是项目级共享
    const png = join(root, '客厅.png')
    writeFileSync(png, Buffer.from('scene'))
    assets.upsert({ projectPath: project.path, kind: 'scene', name: '客厅', filePath: png })

    const ep2Seg = segmentRows(db, ep2)[0]!
    const task = generation.enqueue({
      projectPath: project.path,
      episodeId: ep2,
      segmentNo: 1,
      prompt: '第2集第1段提示词'
    })
    const genRow = db.prepare('SELECT segment_id, episode_id FROM generation WHERE id = ?').get(task.id) as {
      segment_id: string
      episode_id: string
    }
    expect(genRow.segment_id).toBe(ep2Seg.id)
    expect(genRow.episode_id).toBe(ep2)

    // 审批：同号段按集区分
    const insertDone = db.prepare(
      "INSERT INTO generation (id, segment_id, episode_id, version, provider, state) VALUES (?, ?, ?, 9, 'runninghub', 'done')"
    )
    const ep1Seg = segmentRows(db, ep1)[0]!
    insertDone.run('done-ep1', ep1Seg.id, ep1)
    insertDone.run('done-ep2', ep2Seg.id, ep2)

    approval.submit({ projectPath: project.path, episodeId: ep2, segmentNo: 1, verdict: 'pass', note: '第2集过' })
    approval.submit({ projectPath: project.path, segmentNo: 1, verdict: 'reject', note: '第1集驳回' })

    const approvals = db
      .prepare('SELECT segment_id, episode_id, verdict, note FROM approval ORDER BY rowid')
      .all() as { segment_id: string; episode_id: string; verdict: string; note: string }[]
    expect(approvals).toEqual([
      { segment_id: ep2Seg.id, episode_id: ep2, verdict: 'pass', note: '第2集过' },
      { segment_id: ep1Seg.id, episode_id: ep1, verdict: 'reject', note: '第1集驳回' }
    ])
    expect(approval.list({ projectPath: project.path, episodeId: ep2 }).map((r) => r.segmentNo)).toEqual(
      segmentRows(db, ep2).map((r) => r.no)
    )
    projects.close({ path: project.path })
  })
})
