import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { DB_DIR, DB_FILE, openDatabase } from '../db/database'
import { patchPromptForRequest } from './generationService'

function setup(): DatabaseSync {
  const root = mkdtempSync(join(tmpdir(), 'dc-promptpatch-'))
  const db = openDatabase(join(root, 'proj', DB_DIR, DB_FILE))
  db.prepare('INSERT INTO project (id, name, path, aspect, fps, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    'p-1',
    '剧',
    join(root, 'proj'),
    '16:9',
    24,
    new Date().toISOString()
  )
  const add = (kind: string, name: string, path: string): void => {
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(`a-${name}`, 'p-1', kind, name, '[]', JSON.stringify([{ path, sha256: 'x', bytes: 1 }]), '{}', 'ready')
  }
  add('scene', '便利店门口', '资产/generated/scene.png')
  add('character', '赵建飞', '资产/generated/zhao.png')
  add('character', '保安', '资产/generated/bao.png')
  add('prop', '旧伞', '资产/generated/umbrella.png')
  return db
}

const PROMPT = [
  '- 参考图清单：（本段未绑定参考图；按上传顺序编号）',
  '- 参考图职责：@图片1 为人物 A，@图片2 为人物 B，@图片3 作为本段环境底图；编号与上传顺序一一对应。',
  '- 时长预算：请求 14s，有效内容窗 12.67s（前余量 0.5s 静止起幅 + 后余量 0.5s 停稳）；15s 段按约 14s 内容规划。'
].join('\n')

describe('patchPromptForRequest', () => {
  it('按真实参考图顺序改写清单与职责，避免人景错位', () => {
    const db = setup()
    const out = patchPromptForRequest(
      db,
      PROMPT,
      ['资产/generated/scene.png', '资产/generated/zhao.png', '资产/generated/bao.png', '资产/generated/umbrella.png'],
      { requestedSec: 5, contentSec: 4.5 }
    )
    expect(out).toContain('@图片1 = 场景「便利店门口」')
    expect(out).toContain('@图片2 = 角色「赵建飞」')
    expect(out).toContain('@图片3 = 角色「保安」')
    expect(out).toContain('@图片4 = 道具「旧伞」')
    expect(out).toContain('@图片1 为环境底图')
    expect(out).toContain('@图片2、@图片3 为人物')
    expect(out).not.toContain('不得新增参考图之外的人')
    expect(out).not.toContain('人物 A')
    expect(out).toContain('请求 5s')
    db.close()
  })

  it('没有参考图时原样返回', () => {
    const db = setup()
    expect(patchPromptForRequest(db, PROMPT, [], { requestedSec: 5, contentSec: 4.5 })).toBe(PROMPT)
    db.close()
  })
})
