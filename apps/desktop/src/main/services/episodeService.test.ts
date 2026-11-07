import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../db/database'
import type { EpisodeStatus } from '@dc/contracts'
import { createEpisodeService } from './episodeService'

function setup(): { root: string; db: DatabaseSync; svc: ReturnType<typeof createEpisodeService> } {
  const root = mkdtempSync(join(tmpdir(), 'dc-episode-'))
  const db = openDatabase(join(root, '.director', 'app.db'))
  db.prepare(
    "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p1', '剧', ?, '16:9', 24, '2026-01-01T00:00:00.000Z')"
  ).run(root)
  const svc = createEpisodeService({ getDb: () => db })
  return { root, db, svc }
}

function placeholderCount(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS c FROM script_doc WHERE structured IS NULL').get() as { c: number }
  return row.c
}

describe('episodeService', () => {
  it('creates the default episode lazily and keeps one script_doc placeholder', () => {
    const { db, root, svc } = setup()
    const episode = svc.resolve({ projectPath: root })
    expect(episode).not.toBeNull()
    expect(episode?.no).toBe(1)
    expect(episode?.title).toBe('第 1 集')
    expect(episode?.status).toBe('pending')
    expect(svc.list({ projectPath: root })).toHaveLength(1)
    expect(placeholderCount(db)).toBe(1)
    db.close()
  })

  it('creates the next episode with auto number, title and placeholder', () => {
    const { db, root, svc } = setup()
    svc.resolve({ projectPath: root })
    const ep2 = svc.create({ projectPath: root, title: '第2集 对峙' })
    expect(ep2.no).toBe(2)
    expect(ep2.title).toBe('第2集 对峙')
    const ep3 = svc.create({ projectPath: root })
    expect(ep3.no).toBe(3)
    expect(ep3.title).toBe('第 3 集')
    expect(svc.list({ projectPath: root }).map((e) => e.no)).toEqual([1, 2, 3])
    expect(placeholderCount(db)).toBe(3)
    expect(() => svc.create({ projectPath: root, no: 2 })).toThrowError(/已存在/)
    expect(() => svc.create({ projectPath: root, no: 0 })).toThrowError(/正整数/)
    db.close()
  })

  it('renames and sets status', () => {
    const { root, svc } = setup()
    const ep = svc.resolve({ projectPath: root })!
    const renamed = svc.rename({ projectPath: root, id: ep.id, title: ' 第1集 开端 ' })
    expect(renamed.title).toBe('第1集 开端')
    expect(() => svc.rename({ projectPath: root, id: ep.id, title: '   ' })).toThrowError(/不能为空/)
    expect(() => svc.rename({ projectPath: root, id: 'nope', title: 'x' })).toThrowError(/找不到/)

    expect(ep.status).toBe('pending')
    const scripted = svc.setStatus({ projectPath: root, id: ep.id, status: 'scripted' })
    expect(scripted.status).toBe('scripted')
    const done = svc.setStatus({ projectPath: root, id: ep.id, status: 'done' })
    expect(done.status).toBe('done')
    expect(() =>
      svc.setStatus({ projectPath: root, id: ep.id, status: 'bogus' as unknown as EpisodeStatus })
    ).toThrowError(/状态不合法/)
  })

  it('reorders episodes and rejects unknown or duplicate ids', () => {
    const { root, svc } = setup()
    const ep1 = svc.resolve({ projectPath: root })!
    const ep2 = svc.create({ projectPath: root })
    const ep3 = svc.create({ projectPath: root })
    const ordered = svc.reorder({ projectPath: root, ids: [ep3.id, ep1.id, ep2.id] })
    expect(ordered.map((e) => e.id)).toEqual([ep3.id, ep1.id, ep2.id])
    expect(ordered.map((e) => e.no)).toEqual([1, 2, 3])
    // 未列出的集留在末尾，不丢集
    const partial = svc.reorder({ projectPath: root, ids: [ep2.id] })
    expect(partial.map((e) => e.id)).toEqual([ep2.id, ep3.id, ep1.id])
    expect(() => svc.reorder({ projectPath: root, ids: ['nope'] })).toThrowError(/不在本项目/)
    expect(() => svc.reorder({ projectPath: root, ids: [ep1.id, ep1.id] })).toThrowError(/重复/)
    expect(() => svc.reorder({ projectPath: root, ids: [] })).toThrowError(/不能为空/)
  })

  it('refuses to remove the last episode', () => {
    const { root, svc } = setup()
    const ep = svc.resolve({ projectPath: root })!
    expect(() => svc.remove({ projectPath: root, id: ep.id })).toThrowError(/最后一集/)
    expect(svc.list({ projectPath: root })).toHaveLength(1)
  })

  it('removes an episode together with its docs, segments, generations and approvals', () => {
    const { db, root, svc } = setup()
    svc.resolve({ projectPath: root })
    const ep2 = svc.create({ projectPath: root, title: '第2集' })
    db.prepare(
      "INSERT INTO segment (id, project_id, episode_id, no, status, current_version) VALUES ('s2', 'p1', ?, 1, 'pending', 0)"
    ).run(ep2.id)
    db.prepare("INSERT INTO shot (id, segment_id, no, dur_sec, visual) VALUES ('shot2', 's2', 1, 5, 'v')").run()
    db.prepare(
      "INSERT INTO generation (id, segment_id, episode_id, version, provider, state) VALUES ('g2', 's2', ?, 1, 'runninghub', 'done')"
    ).run(ep2.id)
    db.prepare(
      "INSERT INTO approval (id, segment_id, episode_id, version, verdict, at) VALUES ('a2', 's2', ?, 1, 'pass', '2026-01-01T00:00:00.000Z')"
    ).run(ep2.id)

    svc.remove({ projectPath: root, id: ep2.id })

    expect(svc.list({ projectPath: root }).map((e) => e.no)).toEqual([1])
    for (const sql of [
      "SELECT COUNT(*) AS c FROM segment WHERE id = 's2'",
      "SELECT COUNT(*) AS c FROM shot WHERE id = 'shot2'",
      "SELECT COUNT(*) AS c FROM generation WHERE id = 'g2'",
      "SELECT COUNT(*) AS c FROM approval WHERE id = 'a2'",
      'SELECT COUNT(*) AS c FROM script_doc WHERE episode_id = ?'
    ]) {
      const row = (sql.includes('?')
        ? db.prepare(sql).get(ep2.id)
        : db.prepare(sql).get()) as { c: number }
      expect(row.c).toBe(0)
    }
    db.close()
  })

  it('resolves explicit episode and rejects an unknown one', () => {
    const { root, svc } = setup()
    const ep1 = svc.resolve({ projectPath: root })!
    const ep2 = svc.create({ projectPath: root })
    expect(svc.resolve({ projectPath: root, episodeId: ep2.id })?.id).toBe(ep2.id)
    expect(svc.resolve({ projectPath: root })?.id).toBe(ep1.id)
    expect(() => svc.resolve({ projectPath: root, episodeId: 'nope' })).toThrowError(/找不到该集/)
  })

  it('does not leak one project episodes into another database', () => {
    const { db, root, svc } = setup()
    const ep = svc.create({ projectPath: root })
    // 新库独立
    const otherRoot = mkdtempSync(join(tmpdir(), 'dc-episode-other-'))
    const otherDb = openDatabase(join(otherRoot, '.director', 'app.db'))
    otherDb.prepare(
      "INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES ('p9', '别的剧', ?, '16:9', 24, '2026-01-01T00:00:00.000Z')"
    ).run(otherRoot)
    const other = createEpisodeService({ getDb: () => otherDb })
    expect(other.list({ projectPath: otherRoot })).toHaveLength(0)
    expect(other.resolve({ projectPath: otherRoot })?.no).toBe(1)
    expect(other.resolve({ projectPath: otherRoot })?.id).not.toBe(ep.id)
    db.close()
    otherDb.close()
  })
})
