import { describe, expect, it } from 'vitest'
import { EXTRACTION_SYSTEM, buildExtractionRequest, normalizeExtractionAppearance, parseDialogueFallback } from './scriptStructure'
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
    expect(req.system).toContain('dialogue 必须逐条列出')
    expect(String(req.messages[0]?.content)).toContain('小明：走。')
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
})
