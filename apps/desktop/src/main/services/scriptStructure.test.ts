import { describe, expect, it } from 'vitest'
import { buildExtractionRequest, parseDialogueFallback } from './scriptStructure'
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
