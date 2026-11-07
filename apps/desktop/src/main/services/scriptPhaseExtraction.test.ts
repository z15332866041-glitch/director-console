import { describe, expect, it } from 'vitest'
import { EXTRACTION_SYSTEM, parseExtraction } from './scriptStructure'

function base(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    docType: 'prose',
    characters: [],
    scenes: [],
    dialogue: [],
    suggestions: [],
    ...overrides
  }
}

const roots = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => ({ name: `${prefix}${index}`, prompt: `${prefix}提示词${index}` }))

describe('抽取 phases', () => {
  it('parses character/scene phases with parentName and trigger', () => {
    const parsed = parseExtraction(
      base({
        characters: [
          {
            name: '赵建飞',
            aliases: [],
            phases: [
              { name: '常态', prompt: '深灰夹克，短寸头' },
              { name: '受伤', prompt: '左脸擦伤，夹克破口', parentName: '常态', trigger: '受伤' }
            ]
          }
        ],
        scenes: [
          {
            name: '客厅',
            prompt: '木家具，暖光',
            phases: [{ name: '被砸毁', prompt: '家具翻倒，玻璃碎裂', trigger: '砸' }]
          }
        ]
      })
    )
    expect(parsed.characters[0]!.phases).toEqual([
      { name: '常态', prompt: '深灰夹克，短寸头' },
      { name: '受伤', prompt: '左脸擦伤，夹克破口', parentName: '常态', trigger: '受伤' }
    ])
    expect(parsed.scenes[0]!.phases?.[0]!.trigger).toBe('砸')
  })

  it('accepts legacy extraction without phases', () => {
    const parsed = parseExtraction(base({ characters: [{ name: '赵建飞', aliases: [] }], scenes: [{ name: '客厅' }] }))
    expect(parsed.characters[0]!.phases).toBeUndefined()
    expect(parsed.scenes[0]!.phases).toBeUndefined()
  })

  it('caps automatic phases at character 9 / scene 3 and keeps the tree closed', () => {
    const parsed = parseExtraction(
      base({
        characters: [
          { name: '赵建飞', aliases: [], phases: roots('主角', 12) },
          {
            name: '张敏',
            aliases: [],
            phases: [
              { name: 'A', prompt: 'A' },
              { name: 'B', prompt: 'B', parentName: 'A' },
              { name: 'C', prompt: 'C', parentName: 'B' },
              { name: 'D', prompt: 'D', parentName: 'C' }
            ]
          }
        ],
        scenes: [{ name: '客厅', prompt: '木家具', phases: roots('场景', 5) }]
      })
    )
    expect(parsed.characters[0]!.phases).toHaveLength(9)
    expect(parsed.characters[1]!.phases?.map((phase) => phase.name)).toEqual(['A', 'B', 'C', 'D'])
    expect(parsed.scenes[0]!.phases).toHaveLength(3)
  })

  it('documents the phase rules and caps in EXTRACTION_SYSTEM', () => {
    expect(EXTRACTION_SYSTEM).toContain('只提取剧本里确有变化的阶段')
    expect(EXTRACTION_SYSTEM).toContain('NPC 最多 2 个')
    expect(EXTRACTION_SYSTEM).toContain('场景最多 3 个')
    expect(EXTRACTION_SYSTEM).toContain('parentName')
    expect(EXTRACTION_SYSTEM).toContain('trigger')
  })
})
