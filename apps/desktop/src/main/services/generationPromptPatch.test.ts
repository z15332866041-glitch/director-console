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

// 新版六段式渲染出来的形态：@图片N = 类别「名称」 行 + summary + 可选时长行
const PROMPT = [
  '画面中没有任何字幕、台词字幕、标题、水印、logo；不新增任何文字元素；场景原有招牌、价签、包装文字保持参考图原样，不特写；对白只出声，不显示字幕。No subtitles, no captions, no on-screen text, no watermark.',
  '',
  '@图片1 = 场景「旧场景」',
  '@图片2 = 角色「旧人」',
  '',
  'subject_definitions:',
  '<Subject 1> 旧人（S1）……',
  '',
  'summary: 14秒1镜0切。……',
  '- 时长预算：请求 14s，有效内容窗 12.67s（前余量 0.5s 静止起幅 + 后余量 0.5s 停稳）；15s 段按约 14s 内容规划。'
].join('\n')

describe('patchPromptForRequest', () => {
  it('按真实参考图顺序替换 @图片N = 行，不再插入旧的两行', () => {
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
    expect(out).not.toContain('旧场景')
    expect(out).not.toContain('旧人"')
    // 新版不再写「参考图清单 / 参考图职责」两行
    expect(out).not.toContain('- 参考图清单：')
    expect(out).not.toContain('- 参考图职责：')
    // 时长行若存在则更新
    expect(out).toContain('请求 5s')
    db.close()
  })

  it('没有 @图片N = 行时跳过，不抛错也不插入旧两行', () => {
    const db = setup()
    const promptWithoutLegend = '画面约束块\n\nsubject_definitions:\n无。'
    const out = patchPromptForRequest(db, promptWithoutLegend, ['资产/generated/scene.png'], {
      requestedSec: 5,
      contentSec: 4.5
    })
    expect(out).toBe(promptWithoutLegend)
    expect(out).not.toContain('- 参考图清单：')
    db.close()
  })

  it('没有参考图时原样返回', () => {
    const db = setup()
    expect(patchPromptForRequest(db, PROMPT, [], { requestedSec: 5, contentSec: 4.5 })).toBe(PROMPT)
    db.close()
  })
})
