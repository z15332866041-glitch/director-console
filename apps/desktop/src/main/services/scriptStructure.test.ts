import { describe, expect, it } from 'vitest'
import {
  EXTRACTION_SYSTEM,
  buildExtractionRequest,
  fillMissingScenePrompts,
  normalizeExtractionAppearance,
  normalizeExtractionScenes,
  ensureExtractionScenes,
  normalizeSceneAssignments,
  parseDialogueFallback,
  parseExtraction
} from './scriptStructure'
import type { ScriptStructured } from '@dc/contracts'

function structured(texts: string[]): ScriptStructured {
  return {
    raw: texts.join('\n'),
    scenes: texts.map((t, i) => ({ index: i + 1, title: `第${i + 1}场`, text: t })),
    stats: { chars: texts.join('').length, scenes: texts.length }
  }
}

describe('extraction prompt', () => {
  it('asks for dialogue explicitly', () => {
    const req = buildExtractionRequest(structured(['小明：走。']))
    expect(req.system).toContain('dialogue 列出用于拍摄的有效台词')
    expect(req.system).toContain('一行一条')
    expect(String(req.messages[0]?.content)).toContain('小明：走。')
  })

  it('把已有场景/道具名喂给模型，要求沿用原名（否则每次拆解都会重复建资产）', () => {
    const req = buildExtractionRequest(structured(['小明：走。']), 'drama', {
      scenes: ['山西瑞康门店外'],
      props: ['维维无添加蔗糖豆奶粉']
    })
    expect(req.system).toContain('本项目已有资产')
    expect(req.system).toContain('山西瑞康门店外')
    expect(req.system).toContain('维维无添加蔗糖豆奶粉')
    expect(req.system).toContain('一字不改')
  })

  it('项目里还没有资产时，不加已有资产提示块', () => {
    const req = buildExtractionRequest(structured(['小明：走。']))
    expect(req.system).not.toContain('本项目已有资产')
  })

  it('requires judging era/country before writing appearance', () => {
    expect(EXTRACTION_SYSTEM).toContain('先判断故事设定，再写角色外形')
    expect(EXTRACTION_SYSTEM).toContain('setting.era')
    expect(EXTRACTION_SYSTEM).toContain('setting.country')
    expect(EXTRACTION_SYSTEM).toContain('setting.region')
    expect(EXTRACTION_SYSTEM).toContain('中国人，东亚面孔')
    expect(EXTRACTION_SYSTEM).toContain('服装、发型、道具必须符合')
    // NPC 也不能例外
    expect(EXTRACTION_SYSTEM).toContain('NPC')
    expect(EXTRACTION_SYSTEM).toContain('同样必须带族裔与国家')
  })

  it('asks for a six-dimension voice prompt and a 46–56 char preview for speaking roles and the narrator', () => {
    expect(EXTRACTION_SYSTEM).toContain('voicePrompt')
    expect(EXTRACTION_SYSTEM).toContain('voicePreview')
    expect(EXTRACTION_SYSTEM).toContain('六槽位')
    expect(EXTRACTION_SYSTEM).toContain('28–38 字')
    expect(EXTRACTION_SYSTEM).toContain('中性试听句')
    expect(EXTRACTION_SYSTEM).toContain('旁白单独写一条')
    expect(EXTRACTION_SYSTEM).toContain('非主角旁白')
    expect(EXTRACTION_SYSTEM).toContain('同性别角色至少')
    // 六维模板要求的四类可感知维度都在提示里
    expect(EXTRACTION_SYSTEM).toContain('音高档位')
    expect(EXTRACTION_SYSTEM).toContain('胸腔共鸣厚')
    expect(EXTRACTION_SYSTEM).toContain('尾音下压')
    expect(EXTRACTION_SYSTEM).toContain('情绪底色')
  })

  it('asks for scene/prop prompts that follow the story setting, with no people in scenes', () => {
    expect(EXTRACTION_SYSTEM).toContain('"prompt": string?')
    expect(EXTRACTION_SYSTEM).toContain('"timeOfDay": string[]?')
    expect(EXTRACTION_SYSTEM).toContain('"props"')
    // 场景提示词：只写环境、不出现人物、同一场景只写一份基准
    expect(EXTRACTION_SYSTEM).toContain('不要出现任何人物')
    expect(EXTRACTION_SYSTEM).toContain('同一场景只写一份基准')
    // 场景/道具都要服从 setting
    expect(EXTRACTION_SYSTEM).toContain('场景提示词与道具提示词都必须服从这个设定')
    expect(EXTRACTION_SYSTEM).toContain('道具')
  })
})

describe('parseExtraction', () => {
  it('parses scene prompt/timeOfDay and props', () => {
    const out = parseExtraction({
      docType: 'prose',
      characters: [],
      scenes: [
        { name: '客厅', prompt: '1990年代中国北方小城客厅，白天，木家具', timeOfDay: ['day', 'night'] },
        { name: '巷口', prompt: '县城巷口，阴天，水泥墙' }
      ],
      props: [
        { name: '搪瓷缸', prompt: '白底蓝边搪瓷缸，掉瓷', scene: '客厅' },
        { name: '油纸伞', prompt: '深棕色油纸伞，竹骨' }
      ],
      dialogue: [],
      suggestions: []
    })
    expect(out.scenes[0]?.prompt).toContain('客厅')
    expect(out.scenes[0]?.timeOfDay).toEqual(['day', 'night'])
    expect(out.props).toHaveLength(2)
    expect(out.props?.[0]?.scene).toBe('客厅')
    expect(out.props?.[1]?.name).toBe('油纸伞')
  })

  it('keeps legacy extractions without prompt/props working', () => {
    const out = parseExtraction({
      docType: 'prose',
      characters: [{ name: '小明' }],
      scenes: [{ name: '客厅' }],
      dialogue: [],
      suggestions: []
    })
    expect(out.scenes[0]?.prompt).toBeUndefined()
    expect(out.props).toBeUndefined()
  })
})

describe('fillMissingScenePrompts', () => {
  it('场景没有 prompt 时按场景名与故事设定补占位提示词', () => {
    const out = fillMissingScenePrompts({
      docType: 'prose',
      setting: { era: '1990年代', country: '中国', region: '北方小城' },
      characters: [],
      scenes: [{ name: '客厅' }],
      dialogue: [],
      suggestions: []
    })
    expect(out.scenes[0]?.prompt).toContain('1990年代')
    expect(out.scenes[0]?.prompt).toContain('北方小城')
    expect(out.scenes[0]?.prompt).toContain('客厅')
    expect(out.scenes[0]?.prompt).toContain('无人物')
  })

  it('已有 prompt 不被覆盖', () => {
    const out = fillMissingScenePrompts({
      docType: 'prose',
      characters: [],
      scenes: [{ name: '客厅', prompt: '手工写好的场景提示词' }],
      dialogue: [],
      suggestions: []
    })
    expect(out.scenes[0]?.prompt).toBe('手工写好的场景提示词')
  })
})

describe('normalizeExtractionAppearance', () => {
  it('adds the country/ethnicity constraint when the model omits it', () => {
    const out = normalizeExtractionAppearance({
      docType: 'prose',
      setting: { era: '1990年代', country: '中国', region: '北方小城' },
      characters: [
        { name: '小明', aliases: [], appearance: '30 岁男性，方脸，短寸头，深灰夹克' },
        { name: '保安', aliases: [], appearance: '50 岁男性，圆脸，秃顶，蓝色制服' }
      ],
      scenes: [],
      dialogue: [],
      suggestions: []
    })
    expect(out.characters[0]?.appearance).toBe('30 岁男性，方脸，短寸头，深灰夹克，中国人，东亚面孔')
    expect(out.characters[1]?.appearance).toContain('中国人，东亚面孔')
  })

  it('keeps an appearance that already names the ethnicity', () => {
    const out = normalizeExtractionAppearance({
      docType: 'prose',
      characters: [{ name: '小明', aliases: [], appearance: '中国人，东亚面孔，30 岁男性，方脸' }],
      scenes: [],
      dialogue: [],
      suggestions: []
    })
    expect(out.characters[0]?.appearance).toBe('中国人，东亚面孔，30 岁男性，方脸')
  })
})

describe('parseDialogueFallback', () => {
  it('extracts speaker lines with hints', () => {
    const d = parseDialogueFallback(
      structured(['第1场 客厅\n小明：走。\n（画外）小红：等一下\n小明（低语）：别出声\n他站起来'])
    )
    expect(d).toHaveLength(3)
    expect(d[0]).toMatchObject({ speaker: '小明', text: '走。', kind: 'dialogue' })
    expect(d[1]).toMatchObject({ speaker: '小红', kind: 'vo' })
    expect(d[2]).toMatchObject({ speaker: '小明', text: '别出声' })
  })

  it('returns empty for prose without colons', () => {
    expect(parseDialogueFallback(structured(['他走进房间，坐下。']))).toEqual([])
  })

  it('distinguishes 旁白（画外）from 角色（心声）', () => {
    const d = parseDialogueFallback(
      structured([
        [
          '第1场 便利店',
          '旁白（画外）：五年后。',
          '小明（心声）：我不能再等了',
          '（内心）小红：他变了',
          '小红（独白）：这话我说不出口',
          '旁白：二〇二一年三月十三号，他在这家便利店借过两千一百块钱'
        ].join('\n')
      ])
    )
    expect(d).toHaveLength(5)
    expect(d[0]).toMatchObject({ speaker: '旁白', text: '五年后。', kind: 'vo' })
    expect(d[1]).toMatchObject({ speaker: '小明', text: '我不能再等了', kind: 'inner' })
    expect(d[2]).toMatchObject({ speaker: '小红', text: '他变了', kind: 'inner' })
    expect(d[3]).toMatchObject({ speaker: '小红', kind: 'inner' })
    expect(d[4]).toMatchObject({ speaker: '旁白', kind: 'vo' })
  })

  it('抽取 prompt 写明三分类判断规则与例子', () => {
    expect(EXTRACTION_SYSTEM).toContain('"inner"')
    expect(EXTRACTION_SYSTEM).toContain('介绍旁白')
    expect(EXTRACTION_SYSTEM).toContain('五年后')
    expect(EXTRACTION_SYSTEM).toContain('他心想')
    expect(EXTRACTION_SYSTEM).toContain('纯动作/画面描写不是台词')
  })
})

describe('normalizeExtractionScenes', () => {
  it('merges scenes with the same normalized name and unions day/night', () => {
    const extraction = normalizeExtractionScenes({
      docType: 'mixed',
      characters: [],
      scenes: [
        { name: '便利店门口', prompt: '白天，卷帘门，雨棚', timeOfDay: ['day'] },
        { name: '便利店门口 ', prompt: '夜晚，路灯，湿地面', timeOfDay: ['night'] },
        { name: '街道', prompt: '路灯，积水', timeOfDay: ['night'] }
      ],
      dialogue: [],
      suggestions: []
    })
    expect(extraction.scenes).toHaveLength(2)
    const store = extraction.scenes.find((item) => item.name === '便利店门口')!
    expect(store.prompt).toBe('白天，卷帘门，雨棚')
    expect(store.timeOfDay).toEqual(['day', 'night'])
    expect(extraction.scenes.some((item) => item.name === '街道')).toBe(true)
  })
})

describe('抽取阶段的场景归属', () => {
  const script: ScriptStructured = {
    raw: '第1场 便利店门口\n保安：别等了。\n第2场 街道\n赵建飞：五年了。\n第3场 出租屋客厅\n张敏：说清楚。',
    scenes: [
      { index: 1, title: '第1场 便利店门口 · 夜 · 外', text: '保安：别等了。' },
      { index: 2, title: '第2场 街道 · 夜 · 外', text: '赵建飞：五年了。' },
      { index: 3, title: '第3场 出租屋客厅 · 夜 · 内', text: '张敏：说清楚。' }
    ],
    stats: { chars: 20, scenes: 3 }
  }

  function extraction(sceneIndexes: number[], scenes: string[]) {
    return parseExtraction({
      docType: 'prose',
      characters: [],
      scenes: scenes.map((name) => ({ name })),
      dialogue: ['别等了。', '五年了。', '说清楚。'].map((text, index) => ({
        id: `d${index + 1}`,
        sceneIndex: sceneIndexes[index],
        speaker: index === 0 ? '保安' : '赵建飞',
        text,
        kind: 'dialogue'
      })),
      suggestions: []
    })
  }

  it('按整场正文把台词 sceneIndex 归一到 1 起数组序号（纠正 LLM 的 0 起编号）', () => {
    const result = normalizeSceneAssignments(script, extraction([0, 1, 2], ['便利店门口', '街道', '出租屋客厅']))
    expect(result.extraction.dialogue.map((line) => line.sceneIndex)).toEqual([1, 2, 3])
    expect(result.fixed).toBe(3)
  })

  it('LLM 漏抽场景时用剧本场标题补名字，保证每个场景都有 name', () => {
    const filled = ensureExtractionScenes(script, extraction([1, 2, 3], []))
    expect(filled.scenes.map((scene) => scene.name)).toEqual(['便利店门口', '街道', '出租屋客厅'])
  })
})
