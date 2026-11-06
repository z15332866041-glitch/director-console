import { describe, expect, it } from 'vitest'
import { LINE_KIND_LABEL, lineAnnotation, resolveLineKind } from './dialogue'

describe('resolveLineKind', () => {
  it('显式分类原样返回', () => {
    expect(resolveLineKind({ speaker: '小明', text: '走。', kind: 'dialogue' })).toBe('dialogue')
    expect(resolveLineKind({ speaker: '小明', text: '五年后', kind: 'vo' })).toBe('vo')
    expect(resolveLineKind({ speaker: '小明', text: '我不能再等了', kind: 'inner' })).toBe('inner')
    expect(resolveLineKind({ speaker: '小明', text: '他站起来', kind: 'action' })).toBe('action')
  })

  it('说话人是旁白（含别名）时按 vo，不管 kind 写的是什么', () => {
    expect(resolveLineKind({ speaker: '旁白', text: '五年后', kind: 'dialogue' })).toBe('vo')
    expect(resolveLineKind({ speaker: '叙述者', text: '那天雨很大' })).toBe('vo')
    expect(resolveLineKind({ speaker: '老旁', text: '那天雨很大' }, ['老旁'])).toBe('vo')
  })

  it('文本带（心声）（内心）（独白）标记时按 inner', () => {
    expect(resolveLineKind({ speaker: '小明', text: '（心声）我不能再等了' })).toBe('inner')
    expect(resolveLineKind({ speaker: '小明', text: '（内心）他早就变了' })).toBe('inner')
    expect(resolveLineKind({ speaker: '小红', text: '（独白）我不能说' })).toBe('inner')
  })

  it('旧数据 kind 全被写成 dialogue 时，文本标记仍能救回心声', () => {
    expect(resolveLineKind({ speaker: '小明', text: '（心声）我不能再等了', kind: 'dialogue' })).toBe('inner')
  })

  it('普通对白保持 dialogue', () => {
    expect(resolveLineKind({ speaker: '小明', text: '走。' })).toBe('dialogue')
    expect(resolveLineKind({ speaker: '小明', text: '我心里想什么你不知道？' })).toBe('dialogue')
  })
})

describe('lineAnnotation', () => {
  it('对白标开口 + 口型匹配', () => {
    expect(lineAnnotation('dialogue')).toBe('（开口 · 口型匹配）')
  })

  it('旁白标画外，画面人物不开口，且不写口型幅度', () => {
    const text = lineAnnotation('vo')
    expect(text).toContain('旁白')
    expect(text).toContain('画外')
    expect(text).toContain('画面人物不开口')
    expect(text).not.toContain('口型幅度')
    expect(text).not.toContain('（开口')
  })

  it('心声标内心独白，本人不说话不开口，且不写口型幅度', () => {
    const text = lineAnnotation('inner')
    expect(text).toContain('内心独白')
    expect(text).toContain('画外')
    expect(text).toContain('不说话不开口')
    expect(text).not.toContain('口型幅度')
    expect(text).not.toContain('（开口')
  })

  it('四种分类都有中文名', () => {
    expect(LINE_KIND_LABEL).toEqual({ dialogue: '对白', vo: '旁白', inner: '心声', action: '动作' })
  })
})
