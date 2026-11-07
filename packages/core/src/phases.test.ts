import { describe, expect, it } from 'vitest'
import {
  buildPhaseImagePrompt,
  capPhases,
  capScriptPhases,
  matchPhaseByTrigger,
  phaseAncestors,
  phaseDepth,
  phaseTreeOrder,
  rootPhases
} from './phases'
import type { PhaseLike } from './phases'

function phase(name: string, order: number, extra: Partial<PhaseLike> = {}): PhaseLike {
  return { id: name, name, order, prompt: `${name}提示词`, ...extra }
}

/** A(根) → B(受伤子) → D(重伤子子)；C 是 A 的另一条分支 */
const TREE: PhaseLike[] = [
  phase('A', 0),
  phase('B', 1, { parentId: 'A', trigger: '受伤' }),
  phase('C', 2, { parentId: 'A', trigger: '换装、换上、西装' }),
  phase('D', 3, { parentId: 'B', trigger: '重伤、伤口恶化' })
]

describe('phase tree helpers', () => {
  it('orders parents before children and keeps branches independent', () => {
    expect(phaseTreeOrder(TREE).map((item) => item.name)).toEqual(['A', 'B', 'D', 'C'])
    expect(rootPhases(TREE).map((item) => item.name)).toEqual(['A'])
    expect(phaseDepth(TREE, TREE[3]!)).toBe(2)
    expect(phaseAncestors(TREE, 'D').map((item) => item.name)).toEqual(['B', 'A'])
  })

  it('treats a dangling parentId as a root so a broken tree is still usable', () => {
    const broken = [phase('X', 0, { parentId: 'missing' })]
    expect(rootPhases(broken).map((item) => item.name)).toEqual(['X'])
    expect(phaseTreeOrder(broken).map((item) => item.name)).toEqual(['X'])
  })

  it('matches triggers, preferring the deepest/most specific phase', () => {
    expect(matchPhaseByTrigger(TREE, '赵建飞受伤倒地')?.name).toBe('B')
    expect(matchPhaseByTrigger(TREE, '伤口恶化，他快撑不住了')?.name).toBe('D')
    expect(matchPhaseByTrigger(TREE, '他换上了西装')?.name).toBe('C')
    expect(matchPhaseByTrigger(TREE, '今天天气不错')).toBeNull()
  })

  it('caps automatic phases while keeping tree integrity', () => {
    expect(capPhases(TREE, 2).map((item) => item.name)).toEqual(['A', 'B'])
    const many = [phase('A', 0), ...Array.from({ length: 12 }, (_, i) => phase(`R${i}`, i + 1))]
    expect(capPhases(many, 9).map((item) => item.name)).toEqual(['A', 'R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'])
    const script = [
      { name: 'A', prompt: 'a' },
      { name: 'B', prompt: 'b', parentName: 'A' },
      { name: 'C', prompt: 'c', parentName: 'B' },
      { name: 'D', prompt: 'd', parentName: 'C' }
    ]
    expect(capScriptPhases(script, 2).map((item) => item.name)).toEqual(['A', 'B'])
  })

  it('builds root prompts from phase + style + setting, and child prompts force keeping the parent structure', () => {
    const root = buildPhaseImagePrompt({
      kind: 'character',
      phase: { name: 'A', prompt: '四十岁男性，深灰夹克' },
      style: '写实电影感',
      setting: '1990年代中国北方小城'
    })
    expect(root).toContain('四十岁男性，深灰夹克')
    expect(root).toContain('写实电影感')
    expect(root).toContain('1990年代中国北方小城')
    expect(root).not.toContain('以参考图为基准')

    const child = buildPhaseImagePrompt({
      kind: 'character',
      phase: { name: 'B', prompt: '左脸擦伤，夹克破口' },
      parent: { name: 'A' },
      style: '写实电影感',
      setting: '1990年代中国北方小城'
    })
    expect(child).toContain('保持父阶段「A」的长相、脸型、发型、体型与服装结构完全一致')
    expect(child).toContain('仅改：左脸擦伤，夹克破口')
    expect(child).toContain('写实电影感')

    const sceneChild = buildPhaseImagePrompt({
      kind: 'scene',
      phase: { name: 'D', prompt: '墙体开裂，玻璃全碎' },
      parent: { name: 'B' }
    })
    expect(sceneChild).toContain('保持父阶段「B」的构图、机位、建筑与陈设位置完全一致')
  })
})
