import { describe, expect, it } from 'vitest'
import {
  buildPhaseForest,
  childCountOf,
  coverImageOf,
  latestImageOfPhase,
  newPhase,
  phaseGenerationBlocker,
  promptSummary,
  toPhaseDrafts
} from './assetPhases'
import type { AssetImageLike, AssetPhaseLike } from './assetsWall'

const PHASES: AssetPhaseLike[] = [
  { id: 'A', name: '常态', order: 0, prompt: '四十岁男性，深灰夹克' },
  { id: 'B', name: '受伤', order: 1, parentId: 'A', prompt: '左脸擦伤', trigger: '受伤' },
  { id: 'D', name: '重伤', order: 2, parentId: 'B', prompt: '绷带缠头' },
  { id: 'C', name: '西装', order: 3, parentId: 'A', prompt: '深色西装' },
  { id: 'S', name: '独立根', order: 4, prompt: '另一个根' }
]

function image(path: string, phaseId?: string): AssetImageLike {
  return phaseId ? { path, phaseId } : { path }
}

describe('assetPhases', () => {
  it('builds a depth-first forest with parent names and per-phase images', () => {
    const forest = buildPhaseForest(PHASES, [
      image('a1.png', 'A'),
      image('a2.png', 'A'),
      image('b1.png', 'B'),
      image('sheet.png')
    ])
    expect(forest.roots.map((node) => node.phase.id)).toEqual(['A', 'S'])
    expect(forest.flat.map((node) => node.phase.name)).toEqual(['常态', '受伤', '重伤', '西装', '独立根'])
    expect(forest.flat.map((node) => node.depth)).toEqual([0, 1, 2, 1, 0])
    expect(forest.flat[1]!.parentName).toBe('常态')
    expect(forest.flat[0]!.parentName).toBeUndefined()
    expect(forest.flat[0]!.images.map((item) => item.path)).toEqual(['a1.png', 'a2.png'])
    expect(forest.flat[3]!.phase.name).toBe('西装')
    expect(forest.unassigned.map((item) => item.path)).toEqual(['sheet.png'])
  })

  it('treats images of deleted phases as unassigned', () => {
    const forest = buildPhaseForest(PHASES, [image('orphan.png', 'gone')])
    expect(forest.flat.every((node) => node.images.length === 0)).toBe(true)
    expect(forest.unassigned.map((item) => item.path)).toEqual(['orphan.png'])
  })

  it('falls back safely on cyclic / orphaned phase data instead of recursing forever', () => {
    const cyclic: AssetPhaseLike[] = [
      { id: 'X', name: 'X', order: 0, parentId: 'Y', prompt: '' },
      { id: 'Y', name: 'Y', order: 1, parentId: 'X', prompt: '' }
    ]
    const forest = buildPhaseForest(cyclic, [])
    expect(forest.flat.map((node) => node.phase.id)).toEqual(['X', 'Y'])
    expect(forest.roots).toEqual([])
  })

  it('picks the latest image of a phase', () => {
    expect(latestImageOfPhase([image('a1.png', 'A'), image('a2.png', 'A')], 'A')?.path).toBe('a2.png')
    expect(latestImageOfPhase([], 'A')).toBeNull()
  })

  it('covers cards with the cover phase, then the root phase, then the first image', () => {
    const images = [image('a1.png', 'A'), image('b1.png', 'B'), image('c1.png', 'C')]
    expect(coverImageOf({ images, features: {} })?.path).toBe('a1.png')
    expect(coverImageOf({ images, features: { phases: PHASES } })?.path).toBe('a1.png')
    expect(coverImageOf({ images, features: { phases: PHASES, coverPhaseId: 'B' } })?.path).toBe('b1.png')
    // 封面阶段没有图时回退根阶段
    expect(coverImageOf({ images, features: { phases: PHASES, coverPhaseId: 'D' } })?.path).toBe('a1.png')
    // 没有阶段树时保持旧行为：第一张图
    expect(coverImageOf({ images: [image('x.png')], features: {} })?.path).toBe('x.png')
    expect(coverImageOf({ images: [], features: {} })).toBeNull()
  })

  it('blocks child generation until the parent has an image', () => {
    const phases: AssetPhaseLike[] = [
      { id: 'A', name: '常态', order: 0, prompt: 'a' },
      { id: 'B', name: '受伤', order: 1, parentId: 'A', prompt: 'b' }
    ]
    expect(phaseGenerationBlocker(phases, phases[0]!, [])).toBeNull()
    expect(phaseGenerationBlocker(phases, phases[1]!, [])).toBe('先生成父阶段「常态」')
    expect(phaseGenerationBlocker(phases, phases[1]!, [image('a.png', 'A')])).toBeNull()
  })

  it('counts children and converts UI phases to save drafts', () => {
    expect(childCountOf(PHASES, 'A')).toBe(2)
    expect(childCountOf(PHASES, 'D')).toBe(0)
    expect(toPhaseDrafts([PHASES[1]!])).toEqual([
      { id: 'B', name: '受伤', parentId: 'A', prompt: '左脸擦伤', trigger: '受伤' }
    ])
  })

  it('creates a new phase and summarizes prompts on one line', () => {
    const phase = newPhase('  新阶段 ', '  第一行\n第二行  ', 'A', ' 触发 ')
    expect(phase.name).toBe('新阶段')
    expect(phase.prompt).toBe('第一行\n第二行')
    expect(phase.parentId).toBe('A')
    expect(phase.trigger).toBe('触发')
    expect(promptSummary('a\nb   c')).toBe('a b c')
    expect(promptSummary('')).toBe('')
    expect(promptSummary('x'.repeat(80), 10)).toBe('xxxxxxxxxx…')
  })
})
