import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createScriptService } from './scriptService'
import { buildEpisodeSplitRequest, parseEpisodeSplitResult } from './scriptAutoSplit'
import { buildExtractionRequest } from './scriptStructure'
import { parseText } from './scriptParser'

describe('scriptAutoSplit & drama source refinement', () => {
  it('builds split request with duration preset and core-inner-only constraints', () => {
    const req60 = buildEpisodeSplitRequest('第1场 客厅\n长剧本正文内容…', '60s')
    expect(req60.system).toContain('60秒一集')
    expect(req60.system).toContain('只保留核心内心戏')
    expect(req60.system).toContain('算力')

    const req180 = buildEpisodeSplitRequest('第1场 客厅\n长剧本正文内容…', '120_180s')
    expect(req180.system).toContain('2–3分钟一集')

    const reqUnlimited = buildEpisodeSplitRequest('第1场 客厅\n长剧本正文内容…', 'unlimited')
    expect(reqUnlimited.system).toContain('不限时长')
  })

  it('normalizes sequential episode numbers in parseEpisodeSplitResult', () => {
    const parsed = parseEpisodeSplitResult({
      episodes: [
        { no: 5, title: '  第1集 破门捉奸  ', summary: '撞破阴谋', hook: '手机响起神秘来电', text: '  第1场 客厅\n小明：滚！  ' },
        { no: 9, title: '第2集 绝地反杀', text: '第1场 门外\n小明：轮到我了。' }
      ],
      notes: ['已砍去 60% 冗余心理描写']
    })
    expect(parsed.episodes.map((e) => e.no)).toEqual([1, 2])
    expect(parsed.episodes[0]?.title).toBe('第1集 破门捉奸')
    expect(parsed.episodes[0]?.hook).toBe('手机响起神秘来电')
  })

  it('extracts drama script with duration preset and core-inner refinement prompt', () => {
    const structured = parseText('第1场 客厅\n小明：走。')
    const req = buildExtractionRequest(structured, 'drama', undefined, '60s')
    expect(req.system).toContain('源头精炼去水')
    expect(req.system).toContain('只保留核心内心戏')
    expect(req.system).toContain('60秒一集')
  })

  it('runs autoSplitEpisodes and persists confirmed episodes cleanly', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dc-autosplit-'))
    const projects = createProjectService({ recentFile: join(root, 'recent.json') })
    const project = projects.create({ name: '示例项目短剧', path: join(root, 'proj') }).project
    const src = join(root, 'long.txt')
    writeFileSync(src, '第1场 老街\n' + '主角内心戏与铺垫内容。'.repeat(150), 'utf-8')

    const script = createScriptService({ getDb: (p) => projects.getDb(p) })
    await script.importScript({ projectPath: project.path, sourcePath: src })

    const llm = {
      completeJson: async <T,>(_req: unknown, parse: (v: unknown) => T): Promise<{ ok: true; data: T }> => ({
        ok: true,
        data: parse({
          episodes: [
            {
              no: 1,
              title: '第1集 门前冲突',
              summary: '房东上门逼债',
              hook: '神秘契约曝光',
              text: '第1场 示例项目门口（日）\n房东：今天不交租就搬出去！\n阿强（心声）：账本就在我手里。'
            },
            {
              no: 2,
              title: '第2集 当众反杀',
              summary: '亮出真账本打脸',
              hook: '幕后黑手现身',
              text: '第1场 示例项目大堂（日）\n阿强：大家看清楚，到底是谁欠谁！'
            }
          ],
          notes: ['已按 60 秒快节奏拆成 2 集，删去 800 字单人内心铺垫']
        })
      })
    }

    const split = await script.autoSplitEpisodes({
      projectPath: project.path,
      durationPreset: '60s',
      llm
    })
    expect(split.episodes).toHaveLength(2)
    expect(split.episodes[0]?.summary).toBe('房东上门逼债')
    expect(split.notes[0]).toContain('60 秒')

    const confirmed = script.importEpisodesConfirm({
      projectPath: project.path,
      episodes: split.episodes.map((e) => ({ no: e.no, title: e.title, text: e.text }))
    })
    expect(confirmed.episodes).toHaveLength(2)
    projects.close({ path: project.path })
  })
})
