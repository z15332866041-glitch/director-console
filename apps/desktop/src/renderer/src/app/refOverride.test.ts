import { describe, expect, it } from 'vitest'
import type { AssetLike } from './assetsWall'
import {
  addRef,
  buildPickerGroups,
  hasSceneRef,
  isSelected,
  modeText,
  moveRef,
  reorderRef,
  refItemOf,
  removeRef,
  toggleRef
} from './refOverride'
import type { RefOverrideItem } from './refOverride'

function asset(id: string, kind: string, name: string, images: { path: string; phaseId?: string }[], phases?: unknown[]): AssetLike {
  return {
    id,
    kind,
    name,
    status: 'ready',
    images: images.map((image) => ({ ...image })),
    features: phases ? { phases: phases as never } : {}
  }
}

const CHAR = asset(
  'c-1',
  'character',
  '赵建飞',
  [
    { path: '资产/character/A.png', phaseId: 'A' },
    { path: '资产/character/B.png', phaseId: 'B' },
    { path: '资产/character/sheet.png' }
  ],
  [
    { id: 'A', name: '常态', order: 0, prompt: '深灰夹克' },
    { id: 'B', name: '受伤', order: 1, parentId: 'A', prompt: '左脸擦伤', trigger: '受伤' }
  ]
)
const SCENE = asset('s-1', 'scene', '客厅', [{ path: '资产/scene/客厅.png' }])
const PROP = asset('p-1', 'prop', '搪瓷缸', [{ path: '资产/prop/搪瓷缸.png' }])
const GENERATED = asset('g-1', 'generated', '生成图', [{ path: '资产/generated/x.png' }])

const CHAR_ITEM = refItemOf(CHAR, CHAR.images[0]!)
const SCENE_ITEM = refItemOf(SCENE, SCENE.images[0]!)
const PROP_ITEM = refItemOf(PROP, PROP.images[0]!)

describe('手动参考图纯逻辑', () => {
  it('按 人物 → 场景 → 道具 分组，阶段树展开到图，生成图不出现', () => {
    const groups = buildPickerGroups([PROP, GENERATED, SCENE, CHAR])
    expect(groups.map((group) => group.kind)).toEqual(['character', 'scene', 'prop'])
    expect(groups.map((group) => group.label)).toEqual(['人物', '场景', '道具'])
    const character = groups[0]!.assets[0]!
    expect(character.asset.name).toBe('赵建飞')
    expect(character.phases.map((phase) => phase.phase.name)).toEqual(['常态', '受伤'])
    expect(character.phases[1]!.depth).toBe(1)
    expect(character.loose.map((image) => image.path)).toEqual(['资产/character/sheet.png'])
  })

  it('refItemOf 带上阶段 id', () => {
    expect(CHAR_ITEM).toEqual({ assetId: 'c-1', name: '赵建飞', path: '资产/character/A.png', phaseId: 'A' })
    expect(SCENE_ITEM.phaseId).toBeUndefined()
  })

  it('多选不重复、保持选择顺序', () => {
    let list: RefOverrideItem[] = []
    list = addRef(list, SCENE_ITEM, 9).list
    list = addRef(list, CHAR_ITEM, 9).list
    list = addRef(list, CHAR_ITEM, 9).list
    expect(list.map((item) => item.path)).toEqual(['资产/scene/客厅.png', '资产/character/A.png'])
    expect(isSelected(list, CHAR_ITEM)).toBe(true)
  })

  it('超过上限返回 full 且不加图', () => {
    const first = addRef([], SCENE_ITEM, 1)
    expect(first.full).toBe(false)
    const second = addRef(first.list, CHAR_ITEM, 1)
    expect(second.full).toBe(true)
    expect(second.list).toHaveLength(1)
  })

  it('toggle 选/取消同一张图', () => {
    const on = toggleRef([], PROP_ITEM, 9)
    expect(on.list).toHaveLength(1)
    const off = toggleRef(on.list, PROP_ITEM, 9)
    expect(off.list).toHaveLength(0)
  })

  it('上下调整顺序，到边界不动', () => {
    const list = [SCENE_ITEM, CHAR_ITEM, PROP_ITEM]
    expect(moveRef(list, '资产/prop/搪瓷缸.png', -1).map((item) => item.path)).toEqual([
      '资产/scene/客厅.png',
      '资产/prop/搪瓷缸.png',
      '资产/character/A.png'
    ])
    expect(moveRef(list, '资产/scene/客厅.png', -1).map((item) => item.path)).toEqual(list.map((item) => item.path))
    expect(moveRef(list, '资产/prop/搪瓷缸.png', 1).map((item) => item.path)).toEqual(list.map((item) => item.path))
  })

  it('移除指定项', () => {
    const list = [SCENE_ITEM, CHAR_ITEM]
    expect(removeRef(list, '资产/character/A.png').map((item) => item.path)).toEqual(['资产/scene/客厅.png'])
  })

  it('模式文案：自动 / 自动 + 手动补充（N 张）', () => {
    expect(modeText([])).toBe('自动')
    expect(modeText([SCENE_ITEM, CHAR_ITEM, PROP_ITEM])).toBe('自动 + 手动补充 3 张')
  })

  it('拖动排序：reorderRef 把指定项移到目标位置，越界保持原样', () => {
    const list = [SCENE_ITEM, CHAR_ITEM, PROP_ITEM]
    expect(reorderRef(list, 0, 2).map((item) => item.name)).toEqual(['赵建飞', '搪瓷缸', '客厅'])
    expect(reorderRef(list, 2, 0).map((item) => item.name)).toEqual(['搪瓷缸', '客厅', '赵建飞'])
    expect(reorderRef(list, 1, 1)).toBe(list)
    expect(reorderRef(list, -1, 0)).toBe(list)
    expect(reorderRef(list, 0, 9)).toBe(list)
  })

  it('场景门禁判断：手动列表里有没有场景资产图', () => {
    expect(hasSceneRef([SCENE_ITEM, CHAR_ITEM], [SCENE, CHAR, PROP])).toBe(true)
    expect(hasSceneRef([CHAR_ITEM, PROP_ITEM], [SCENE, CHAR, PROP])).toBe(false)
  })
})
