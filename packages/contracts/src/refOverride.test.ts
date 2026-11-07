import { describe, expect, it } from 'vitest'
import { parseRefOverride } from './refOverride'

describe('parseRefOverride', () => {
  it('reads a JSON array in order and keeps phaseId', () => {
    const refs = parseRefOverride(
      JSON.stringify([
        { assetId: 'a1', name: '客厅', path: '资产/scene/客厅.png' },
        { assetId: 'a2', name: '赵建飞', path: '资产/character/A.png', phaseId: 'P1' }
      ])
    )
    expect(refs).toEqual([
      { assetId: 'a1', name: '客厅', path: '资产/scene/客厅.png' },
      { assetId: 'a2', name: '赵建飞', path: '资产/character/A.png', phaseId: 'P1' }
    ])
  })

  it('treats NULL / empty / bad JSON as automatic (empty list)', () => {
    expect(parseRefOverride(null)).toEqual([])
    expect(parseRefOverride(undefined)).toEqual([])
    expect(parseRefOverride('')).toEqual([])
    expect(parseRefOverride('  ')).toEqual([])
    expect(parseRefOverride('not json')).toEqual([])
    expect(parseRefOverride('{}')).toEqual([])
    expect(parseRefOverride([])).toEqual([])
  })

  it('drops bad items and dedupes by path, keeping the first occurrence', () => {
    const refs = parseRefOverride([
      { assetId: 'a1', name: '客厅', path: '资产/scene/客厅.png' },
      { assetId: 'a1', name: '客厅', path: '资产/scene/客厅.png' },
      { assetId: '', name: '空 id', path: '资产/scene/x.png' },
      { assetId: 'a3', name: '缺路径' },
      'garbage'
    ])
    expect(refs).toEqual([{ assetId: 'a1', name: '客厅', path: '资产/scene/客厅.png' }])
  })
})
