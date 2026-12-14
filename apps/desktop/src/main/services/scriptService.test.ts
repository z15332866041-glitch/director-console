import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { createCharacterService } from './characterService'
import { createStorySettingService } from './storySetting'
import { appError } from '@dc/contracts'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-script-'))
  const svc = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = svc.create({ name: '剧', path: join(root, 'proj') }).project
  return { root, svc, project }
}

describe('scriptService', () => {
  it('imports, copies and stores structured', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。\n第2场 街道\n（空镜）', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    const r = await script.importScript({ projectPath: project.path, sourcePath: src })
    expect(r.structured.scenes).toHaveLength(2)
    expect(sortedFiles(join(project.path, '剧本', '导入'))).toContain('a.txt')
    expect(readFileSync(join(project.path, '剧本', '正文.md'), 'utf-8')).toContain('第1场')
    const got = script.get({ projectPath: project.path })
    expect((got?.structured as { raw: string }).raw).toContain('小明')
    svc.close({ path: project.path })
  })

  it('extracts structure and persists it', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })
    const sample = {
      docType: 'prose' as const,
      characters: [{ name: '小明', aliases: [] }],
      scenes: [{ name: '客厅' }],
      dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '小明', text: '走。', kind: 'dialogue' as const }],
      suggestions: ['核对台词条数']
    }
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse(sample)
      })
    }
    const out = await script.extract({ projectPath: project.path, llm })
    expect(out.characters[0]?.name).toBe('小明')
    const got = script.get({ projectPath: project.path }) as { structured: { extraction?: { dialogue: unknown[] } } }
    expect(got.structured.extraction?.dialogue).toHaveLength(1)
    // 抽取只写结构化数据，不自动生成提示词（提示词由用户在提示词页选参数后手动生成）
    const db = svc.getDb(project.path)!
    const revs = db.prepare('SELECT COUNT(*) AS c FROM prompt_rev').get() as { c: number }
    expect(revs.c).toBe(0)
    svc.close({ path: project.path })
  })

  it('saves edited extraction', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({
          docType: 'prose',
          characters: [{ name: '小明' }],
          scenes: [{ name: '客厅' }],
          dialogue: [],
          suggestions: []
        })
      })
    }
    const ex = await script.extract({ projectPath: project.path, llm })
    const saved = script.saveExtraction({
      projectPath: project.path,
      extraction: { ...ex, characters: [{ name: '小明改', aliases: ['明'] }] }
    })
    expect(saved.characters[0]?.name).toBe('小明改')
    const got = script.get({ projectPath: project.path }) as {
      structured: { extraction?: { characters: { name: string }[] } }
    }
    expect(got.structured.extraction?.characters[0]?.name).toBe('小明改')
    svc.close({ path: project.path })
  })

  it('persists extracted appearance into the character table without touching importance', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    const characters = createCharacterService({ getDb: (p) => svc.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({
          docType: 'prose',
          characters: [
            { name: '小明', aliases: ['明明'], appearance: '30 岁男性，方脸，短寸头，深灰夹克' },
            { name: '保安', aliases: [], appearance: '50 岁男性，圆脸，秃顶，蓝色制服' }
          ],
          scenes: [{ name: '客厅' }],
          dialogue: [],
          suggestions: []
        })
      })
    }
    await script.extract({ projectPath: project.path, llm })
    // 抽取即写入角色表
    const afterExtract = characters.list({ projectPath: project.path })
    expect(afterExtract.find((c) => c.name === '小明')?.appearance).toBe('30 岁男性，方脸，短寸头，深灰夹克，中国人，东亚面孔')
    expect(afterExtract.find((c) => c.name === '保安')?.appearance).toBe('50 岁男性，圆脸，秃顶，蓝色制服，中国人，东亚面孔')

    // 用户把保安标成 NPC 后，再保存抽取结果只更新外形，不覆盖重要度
    characters.setImportance({ projectPath: project.path, name: '保安', importance: 'npc' })
    script.saveExtraction({
      projectPath: project.path,
      extraction: {
        docType: 'prose',
        characters: [
          { name: '小明', aliases: ['明明'], appearance: '31 岁男性，方脸，短寸头，黑色风衣' },
          { name: '保安', aliases: [], appearance: '52 岁男性，圆脸，秃顶，洗旧的蓝色制服' },
          { name: '新角色', aliases: [], appearance: '18 岁女性，鹅蛋脸，马尾，白 T 恤' }
        ],
        scenes: [{ name: '客厅' }],
        dialogue: [],
        suggestions: []
      }
    })
    const afterSave = characters.list({ projectPath: project.path })
    const security = afterSave.find((c) => c.name === '保安')
    expect(security?.importance).toBe('npc')
    expect(security?.appearance).toBe('52 岁男性，圆脸，秃顶，洗旧的蓝色制服，中国人，东亚面孔')
    expect(afterSave.find((c) => c.name === '小明')?.appearance).toBe('31 岁男性，方脸，短寸头，黑色风衣，中国人，东亚面孔')
    expect(afterSave.find((c) => c.name === '新角色')?.appearance).toBe('18 岁女性，鹅蛋脸，马尾，白 T 恤，中国人，东亚面孔')
    svc.close({ path: project.path })
  })

  it('parses 1990s small-town setting, binds it to the project and keeps ethnicity in appearance', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 县城街口（1993年）\n保安：同志，登记一下。', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    const storySetting = createStorySettingService({ getDb: (p) => svc.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({
          docType: 'prose',
          setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
          characters: [
            { name: '小明', aliases: [], appearance: '30 岁男性，方脸，短寸头，深灰夹克' },
            { name: '保安', aliases: [], appearance: '50 岁男性，圆脸，秃顶，旧蓝制服' }
          ],
          scenes: [{ name: '县城街口' }],
          dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '保安', text: '同志，登记一下。', kind: 'dialogue' }],
          suggestions: []
        })
      })
    }
    const out = await script.extract({ projectPath: project.path, llm })
    // 年代/国家/地域 被解析
    expect(out.setting).toMatchObject({ era: '1990年代', country: '中国', region: '北方小城' })
    // 所有角色（含保安）外形都带族裔/国家
    expect(out.characters.find((c) => c.name === '保安')?.appearance).toContain('中国人，东亚面孔')
    expect(out.characters.find((c) => c.name === '小明')?.appearance).toContain('中国人，东亚面孔')
    // 项目级设定持久化，角色页/生图可直接读到
    expect(storySetting.get({ projectPath: project.path })).toMatchObject({
      era: '1990年代',
      country: '中国',
      region: '北方小城',
      note: '市井现实'
    })
    svc.close({ path: project.path })
  })

  it('keeps old extractions without setting working (defaults to contemporary China)', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 客厅\n小明：走。', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    const storySetting = createStorySettingService({ getDb: (p) => svc.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })
    const saved = script.saveExtraction({
      projectPath: project.path,
      extraction: {
        docType: 'prose',
        characters: [{ name: '小明', aliases: [], appearance: '30 岁男性，方脸' }],
        scenes: [],
        dialogue: [],
        suggestions: []
      }
    })
    expect(saved.setting).toBeUndefined()
    expect(saved.characters[0]?.appearance).toContain('中国人，东亚面孔')
    expect(storySetting.get({ projectPath: project.path })).toMatchObject({ era: '当代', country: '中国' })
    svc.close({ path: project.path })
  })

  it('propagates llm errors', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场\n台词', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })
    const llm = {
      completeJson: async () => ({ ok: false as const, error: appError('auth', 'AUTH', 'no key') })
    }
    await expect(script.extract({ projectPath: project.path, llm })).rejects.toThrowError(/no key/)
    svc.close({ path: project.path })
  })

  it('errors without open project', async () => {
    const { root, svc } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, 'x', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    await expect(script.importScript({ projectPath: join(root, 'nope'), sourcePath: src })).rejects.toThrowError(/先打开项目/)
  })

  it('重复点击结构化抽取时清理过期无图自动占位，同时保留有图/手动/已改提示词/他集资产', async () => {
    const { root, svc, project } = setup()
    const src = join(root, 'a.txt')
    writeFileSync(src, '第1场 门头\n兰姐：天塌了！', 'utf-8')
    const script = createScriptService({ getDb: (p) => svc.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })
    const db = svc.getDb(project.path)!
    const pid = (db.prepare('SELECT id FROM project LIMIT 1').get() as { id: string }).id

    // 1. 已有图资产 + 用户手动建资产 + 历史脏重复空占位
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'scene-ready',
      pid,
      'scene',
      '山西瑞康门店外',
      '[]',
      JSON.stringify([{ path: '资产/scene/门头.png', sha256: 'a'.repeat(64), bytes: 10 }]),
      JSON.stringify({ prompt: '门头', source: 'extraction', kind: 'scene' }),
      'ready'
    )
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'scene-dup',
      pid,
      'scene',
      '山西瑞康门店门头外',
      '[]',
      '[]',
      JSON.stringify({ prompt: '重复占位', source: 'extraction', kind: 'scene' }),
      'missing'
    )
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'prop-manual',
      pid,
      'prop',
      '手动传家宝',
      '[]',
      '[]',
      JSON.stringify({ kind: 'prop' }),
      'missing'
    )
    db.prepare(
      'INSERT INTO asset (id, project_id, kind, name, aliases, images, features, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      'prop-edited',
      pid,
      'prop',
      '手改提示词道具',
      '[]',
      '[]',
      JSON.stringify({ prompt: '用户手改', promptEdited: true, source: 'extraction', kind: 'prop' }),
      'missing'
    )

    // 2. 第一次抽取：抽出 门头正门外 + 透明大圆框眼镜 + 白色电动车
    let round = 0
    const responses = [
      {
        docType: 'prose',
        characters: [{ name: '兰姐', aliases: [] }],
        scenes: [{ name: '山西瑞康门店门头正门外', prompt: '山西瑞康门店外实景', timeOfDay: ['day'] }],
        props: [
          { name: '透明大圆框眼镜', prompt: '透明大圆框眼镜' },
          { name: '白色电动车', prompt: '白色电动车' }
        ],
        dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '兰姐', text: '天塌了！', kind: 'dialogue' }],
        suggestions: []
      },
      // 第二次抽取：眼镜换写法，且去掉白色电动车，换成一个全新道具「纸箱」
      {
        docType: 'prose',
        characters: [{ name: '兰姐', aliases: [] }],
        scenes: [{ name: '山西瑞康门店外', prompt: '山西瑞康门店外实景', timeOfDay: ['day'] }],
        props: [
          { name: '透明细边圆框眼镜', prompt: '透明细边圆框眼镜' },
          { name: '牛皮纸箱', prompt: '普通超市牛皮纸箱' }
        ],
        dialogue: [{ id: 'd1', sceneIndex: 1, speaker: '兰姐', text: '天塌了！', kind: 'dialogue' }],
        suggestions: []
      }
    ]
    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse(responses[round++]!)
      })
    }

    await script.extract({ projectPath: project.path, llm })
    const after1 = db.prepare('SELECT kind, name FROM asset ORDER BY kind, name').all() as { kind: string; name: string }[]
    // 历史重复占位 山西瑞康门店门头外 被清理，只剩已有图的 山西瑞康门店外
    expect(after1.filter((a) => a.kind === 'scene').map((a) => a.name)).toEqual(['山西瑞康门店外'])
    expect(after1.filter((a) => a.kind === 'prop').map((a) => a.name).sort()).toEqual(
      ['手动传家宝', '手改提示词道具', '白色电动车', '透明大圆框眼镜'].sort()
    )

    await script.extract({ projectPath: project.path, llm })
    const after2 = db.prepare('SELECT kind, name FROM asset ORDER BY kind, name').all() as { kind: string; name: string }[]
    // 第二次重抽：透明细边圆框眼镜复用了透明大圆框眼镜，过期的白色电动车被清掉，手动和手改提示词的都保留
    expect(after2.filter((a) => a.kind === 'scene').map((a) => a.name)).toEqual(['山西瑞康门店外'])
    expect(after2.filter((a) => a.kind === 'prop').map((a) => a.name).sort()).toEqual(
      ['手动传家宝', '手改提示词道具', '牛皮纸箱', '透明大圆框眼镜'].sort()
    )
    svc.close({ path: project.path })
  })
})

function sortedFiles(dir: string): string[] {
  return readdirSync(dir)
}
