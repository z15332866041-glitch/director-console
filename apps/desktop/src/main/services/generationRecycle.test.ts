import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { MIGRATIONS } from '../db/schema'
import { RECYCLE_ROOT, recycleSupersededVersions } from './generationRecycle'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-recycle-'))
  const db = new DatabaseSync(join(root, 'app.db'))
  db.exec('PRAGMA foreign_keys = ON')
  for (const m of MIGRATIONS) {
    if (typeof m.sql === 'string') db.exec(m.sql)
  }
  const pid = 'p1'
  const now = new Date().toISOString()
  db.prepare('INSERT INTO project (id, name, path, created_at) VALUES (?, ?, ?, ?)').run(pid, '剧', root, now)
  db.prepare(
    'INSERT INTO episode (id, project_id, no, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run('e1', pid, 1, '第1集', now, now)
  db.prepare(
    "INSERT INTO segment (id, project_id, episode_id, no, genre, requested_sec, content_sec) VALUES ('s5', ?, 'e1', 5, 'drama', 12, 11)"
  ).run(pid)

  const writeVideo = (rel: string): void => {
    const dir = rel.slice(0, rel.lastIndexOf('/'))
    mkdirSync(join(root, dir), { recursive: true })
    writeFileSync(join(root, rel), Buffer.from(rel))
  }
  const addGen = (id: string, version: number, file: string, request: unknown = {}): void => {
    db.prepare(
      "INSERT INTO generation (id, segment_id, episode_id, version, provider, request, state, file) VALUES (?, 's5', 'e1', ?, 'runninghub', ?, 'done', ?)"
    ).run(id, version, JSON.stringify(request), file)
    writeVideo(file)
  }
  return { root, db, addGen }
}

describe('旧版本成片回收', () => {
  it('只留最新一版在段目录，旧的移进回收站并同步 DB 路径', () => {
    const { root, db, addGen } = setup()
    addGen('g1', 1, '生成/第01集/段05/段05-V1.mp4')
    addGen('g2', 2, '生成/第01集/段05/段05-V2.mp4')

    const moved = recycleSupersededVersions({
      db,
      projectPath: root,
      keepGenerationId: 'g2',
      keepFile: '生成/第01集/段05/段05-V2.mp4'
    })

    expect(moved).toEqual([
      { from: '生成/第01集/段05/段05-V1.mp4', to: `${RECYCLE_ROOT}/生成/第01集/段05/段05-V1.mp4` }
    ])
    // 新版原地不动，旧版已挪走
    expect(existsSync(join(root, '生成/第01集/段05/段05-V2.mp4'))).toBe(true)
    expect(existsSync(join(root, '生成/第01集/段05/段05-V1.mp4'))).toBe(false)
    expect(existsSync(join(root, `${RECYCLE_ROOT}/生成/第01集/段05/段05-V1.mp4`))).toBe(true)
    // DB 路径跟着改，版本列表/预览仍能打开
    expect(db.prepare("SELECT file FROM generation WHERE id = 'g1'").get()).toMatchObject({
      file: `${RECYCLE_ROOT}/生成/第01集/段05/段05-V1.mp4`
    })
    db.close()
  })

  it('幂等：重复回收不会把回收站里的文件再套一层', () => {
    const { root, db, addGen } = setup()
    addGen('g1', 1, '生成/第01集/段05/段05-V1.mp4')
    addGen('g2', 2, '生成/第01集/段05/段05-V2.mp4')
    recycleSupersededVersions({ db, projectPath: root, keepGenerationId: 'g2', keepFile: '生成/第01集/段05/段05-V2.mp4' })
    const again = recycleSupersededVersions({
      db,
      projectPath: root,
      keepGenerationId: 'g2',
      keepFile: '生成/第01集/段05/段05-V2.mp4'
    })
    expect(again).toEqual([])
    expect(existsSync(join(root, `${RECYCLE_ROOT}/生成/第01集/段05/段05-V1.mp4`))).toBe(true)
    db.close()
  })

  it('分镜单镜头成片不受段级回收影响，且同名不覆盖', () => {
    const { root, db, addGen } = setup()
    // 段级两版
    addGen('g1', 1, '生成/第01集/段05/段05-V1.mp4')
    addGen('g2', 2, '生成/第01集/段05/段05-V2.mp4')
    // 同一段下某镜头的单独成片两版（同名文件在不同目录互不干扰）
    // 版本号在 segment_id 内全局递增（段级与单镜头共用计数器）
    addGen('shot1', 3, '生成/第01集/分镜/段05-镜1-V1.mp4', { shot: { id: 'sh1', no: 1, durSec: 4 } })
    addGen('shot2', 4, '生成/第01集/分镜/段05-镜1-V2.mp4', { shot: { id: 'sh1', no: 1, durSec: 4 } })
    // 另一镜头，不该被 sh1 的回收带走
    addGen('shotOther', 5, '生成/第01集/分镜/段05-镜2-V1.mp4', { shot: { id: 'sh2', no: 2, durSec: 5 } })

    recycleSupersededVersions({
      db,
      projectPath: root,
      keepGenerationId: 'g2',
      keepFile: '生成/第01集/段05/段05-V2.mp4'
    })
    // 段级回收不碰分镜目录
    expect(existsSync(join(root, '生成/第01集/分镜/段05-镜1-V1.mp4'))).toBe(true)

    const moved = recycleSupersededVersions({
      db,
      projectPath: root,
      keepGenerationId: 'shot2',
      keepFile: '生成/第01集/分镜/段05-镜1-V2.mp4'
    })
    expect(moved.map((m) => m.from)).toEqual(['生成/第01集/分镜/段05-镜1-V1.mp4'])
    // 另一镜头的成片保持原位
    expect(existsSync(join(root, '生成/第01集/分镜/段05-镜2-V1.mp4'))).toBe(true)
    expect(existsSync(join(root, `${RECYCLE_ROOT}/生成/第01集/分镜/段05-镜1-V1.mp4`))).toBe(true)
    db.close()
  })

  it('磁盘上已不存在的旧版：不改 DB、不报错', () => {
    const { root, db, addGen } = setup()
    addGen('g1', 1, '生成/第01集/段05/段05-V1.mp4')
    addGen('g2', 2, '生成/第01集/段05/段05-V2.mp4')
    // 模拟用户手工删掉了旧文件
    rmSync(join(root, '生成/第01集/段05/段05-V1.mp4'))
    const moved = recycleSupersededVersions({
      db,
      projectPath: root,
      keepGenerationId: 'g2',
      keepFile: '生成/第01集/段05/段05-V2.mp4'
    })
    expect(moved).toEqual([])
    expect(db.prepare("SELECT file FROM generation WHERE id = 'g1'").get()).toMatchObject({
      file: '生成/第01集/段05/段05-V1.mp4'
    })
    db.close()
  })
})
