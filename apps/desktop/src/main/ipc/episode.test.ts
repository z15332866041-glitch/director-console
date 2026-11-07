import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runHandler } from './router'
import {
  episodeCreateSchema,
  episodeRemoveSchema,
  episodeRenameSchema,
  episodeReorderSchema,
  episodeSetStatusSchema
} from './episode'
import { createEpisodeService } from '../services/episodeService'
import { createProjectService } from '../services/projectService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-ep-ipc-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  const svc = createEpisodeService({ getDb: (p) => projects.getDb(p) })
  return { root, projects, project, svc }
}

describe('episode IPC 入参校验（zod）', () => {
  it('create 拒绝非法集号与缺 projectPath', async () => {
    for (const raw of [
      { projectPath: '/p', no: 0 },
      { projectPath: '/p', no: 1.5 },
      { projectPath: '/p', no: '2' },
      { no: 1 }
    ]) {
      const r = await runHandler('dc:episode:create', episodeCreateSchema, () => null, raw)
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.error.code).toBe('VALIDATION')
        expect(r.error.message).toContain('参数不合法')
      }
    }
  })

  it('create 接受只给项目路径（集号自动取最大 +1）', async () => {
    const r = await runHandler('dc:episode:create', episodeCreateSchema, () => null, { projectPath: '/p' })
    expect(r.ok).toBe(true)
  })

  it('rename 拒绝空标题与缺 id', async () => {
    for (const raw of [
      { projectPath: '/p', id: 'e1', title: '' },
      { projectPath: '/p', title: '第 2 集' },
      { projectPath: '/p', id: '', title: 'x' }
    ]) {
      const r = await runHandler('dc:episode:rename', episodeRenameSchema, () => null, raw)
      expect(r.ok).toBe(false)
    }
  })

  it('remove 必须有 id', async () => {
    expect((await runHandler('dc:episode:remove', episodeRemoveSchema, () => null, { projectPath: '/p' })).ok).toBe(
      false
    )
    expect(
      (await runHandler('dc:episode:remove', episodeRemoveSchema, () => null, { projectPath: '/p', id: 'e1' })).ok
    ).toBe(true)
  })

  it('reorder 拒绝空列表与非字符串 id', async () => {
    for (const raw of [
      { projectPath: '/p', ids: [] },
      { projectPath: '/p', ids: ['a', 2] },
      { projectPath: '/p' }
    ]) {
      const r = await runHandler('dc:episode:reorder', episodeReorderSchema, () => null, raw)
      expect(r.ok).toBe(false)
    }
  })

  it('setStatus 只接受四种集状态', async () => {
    for (const status of ['pending', 'scripted', 'storyboarded', 'done']) {
      const r = await runHandler('dc:episode:setStatus', episodeSetStatusSchema, () => null, {
        projectPath: '/p',
        id: 'e1',
        status
      })
      expect(r.ok).toBe(true)
    }
    const bad = await runHandler('dc:episode:setStatus', episodeSetStatusSchema, () => null, {
      projectPath: '/p',
      id: 'e1',
      status: 'bogus'
    })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error.message).toContain('参数不合法')
  })
})

describe('episode 服务错误信息可执行', () => {
  it('不能删最后一集', () => {
    const { projects, project, svc } = setup()
    const [episode] = svc.list({ projectPath: project.path })
    expect(() => svc.remove({ projectPath: project.path, id: episode!.id })).toThrow(/至少保留一集/)
    projects.close({ path: project.path })
  })

  it('重复集号给出明确提示', () => {
    const { projects, project, svc } = setup()
    expect(() => svc.create({ projectPath: project.path, no: 1 })).toThrow(/第 1 集已存在/)
    projects.close({ path: project.path })
  })

  it('重命名为空标题 / 空集号非法', () => {
    const { projects, project, svc } = setup()
    const [episode] = svc.list({ projectPath: project.path })
    expect(() => svc.rename({ projectPath: project.path, id: episode!.id, title: '  ' })).toThrow(/集标题不能为空/)
    expect(() => svc.create({ projectPath: project.path, no: 0 })).toThrow(/集号必须是正整数/)
    projects.close({ path: project.path })
  })

  it('排序拒绝项目外的集', () => {
    const { projects, project, svc } = setup()
    expect(() => svc.reorder({ projectPath: project.path, ids: ['nope'] })).toThrow(/集不在本项目/)
    projects.close({ path: project.path })
  })

  it('删集级联清掉该集的分镜/剧本，保留其他集', () => {
    const { projects, project, svc } = setup()
    const db = projects.getDb(project.path)!
    const first = svc.list({ projectPath: project.path })[0]!
    const second = svc.create({ projectPath: project.path })
    const insert = db.prepare(
      'INSERT INTO segment (id, project_id, episode_id, no, status, current_version) VALUES (?, (SELECT id FROM project LIMIT 1), ?, 1, ?, 0)'
    )
    insert.run('seg-a', first.id, 'pending')
    insert.run('seg-b', second.id, 'pending')

    svc.remove({ projectPath: project.path, id: second.id })
    const left = db.prepare('SELECT id, episode_id FROM segment').all() as { id: string; episode_id: string }[]
    expect(left).toEqual([{ id: 'seg-a', episode_id: first.id }])
    expect(svc.list({ projectPath: project.path })).toHaveLength(1)
    projects.close({ path: project.path })
  })
})
