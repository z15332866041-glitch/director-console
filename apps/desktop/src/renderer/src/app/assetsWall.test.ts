import { describe, expect, it } from 'vitest'
import {
  assetSummary,
  buildAssetCards,
  collectUsage,
  filterAssets,
  kindLabel,
  refText,
  withAsset,
  withoutAsset
} from './assetsWall'
import type { AssetLike, SegmentRefs } from './assetsWall'

const asset = (id: string, kind: string, name: string, images = 1): AssetLike => ({
  id,
  kind,
  name,
  status: images ? 'ready' : 'missing',
  images: Array.from({ length: images }, (_, i) => ({ path: `资产/${kind}/${name}-${i}.png` }))
})

const ASSETS: AssetLike[] = [
  asset('a1', 'character', '赵建飞'),
  asset('a2', 'character', '张敏'),
  asset('a3', 'scene', '客厅'),
  asset('a4', 'scene', '街道', 0),
  asset('a5', 'prop', '手机'),
  asset('a6', 'generated', '参考图 A')
]

const REFS: SegmentRefs[] = [
  { segmentNo: 1, refs: [{ assetId: 'a1', name: '赵建飞', exists: true }, { assetId: 'a3', name: '客厅', exists: true }] },
  { segmentNo: 2, refs: [{ assetId: 'a1', name: '赵建飞', exists: true }] },
  { segmentNo: 3, refs: [] },
  { segmentNo: 4, refs: [{ name: '无 id 的引用', exists: false }] }
]

describe('collectUsage', () => {
  it('统计每个资产被哪些段引用（升序）', () => {
    const usage = collectUsage(REFS)
    expect(usage.byAsset['a1']).toEqual([1, 2])
    expect(usage.byAsset['a3']).toEqual([1])
    expect(usage.byAsset['a2']).toBeUndefined()
  })

  it('记录每段已有的资产 id，供绑定/解绑整体回写', () => {
    const usage = collectUsage(REFS)
    expect(usage.bySegment[1]).toEqual(['a1', 'a3'])
    expect(usage.bySegment[3]).toEqual([])
    // 没有 assetId 的旧数据不算引用
    expect(usage.bySegment[4]).toEqual([])
  })

  it('空输入不抛错', () => {
    expect(collectUsage([])).toEqual({ byAsset: {}, bySegment: {} })
  })
})

describe('buildAssetCards', () => {
  it('按 角色 → 场景 → 道具 → 生成图 排序，未使用排组内后面', () => {
    const cards = buildAssetCards(ASSETS, collectUsage(REFS))
    expect(cards.map((c) => c.asset.id)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])
    expect(cards[0]?.used).toBe(true)
    expect(cards.find((c) => c.asset.id === 'a4')?.used).toBe(false)
  })

  it('没有图片的资产 imageCount 为 0', () => {
    const cards = buildAssetCards(ASSETS, collectUsage(REFS))
    expect(cards.find((c) => c.asset.id === 'a4')?.imageCount).toBe(0)
  })
})

describe('filterAssets', () => {
  const cards = buildAssetCards(ASSETS, collectUsage(REFS))

  it('按分组筛选', () => {
    expect(filterAssets(cards, 'all', '')).toHaveLength(6)
    expect(filterAssets(cards, 'character', '')).toHaveLength(2)
    expect(filterAssets(cards, 'scene', '')).toHaveLength(2)
    expect(filterAssets(cards, 'prop', '')).toHaveLength(1)
    expect(filterAssets(cards, 'generated', '')).toHaveLength(1)
  })

  it('按名称搜索，和分组叠加', () => {
    expect(filterAssets(cards, 'all', '赵').map((c) => c.asset.name)).toEqual(['赵建飞'])
    expect(filterAssets(cards, 'character', '张').map((c) => c.asset.name)).toEqual(['张敏'])
    expect(filterAssets(cards, 'scene', '张')).toHaveLength(0)
  })
})

describe('assetSummary / refText / kindLabel', () => {
  const cards = buildAssetCards(ASSETS, collectUsage(REFS))

  it('汇总未使用数量', () => {
    const s = assetSummary(cards)
    expect(s.total).toBe(6)
    expect(s.unused).toBe(4)
    expect(s.characters).toBe(2)
    expect(s.scenes).toBe(2)
    expect(s.props).toBe(1)
  })

  it('引用文案', () => {
    expect(refText(0)).toBe('未使用')
    expect(refText(2)).toBe('2 段引用')
  })

  it('类型中文名', () => {
    expect(kindLabel('character')).toBe('角色')
    expect(kindLabel('other')).toBe('other')
  })
})

describe('withAsset / withoutAsset', () => {
  it('追加去重，最多 9 张', () => {
    expect(withAsset(['a1'], 'a2')).toEqual(['a1', 'a2'])
    expect(withAsset(['a1'], 'a1')).toEqual(['a1'])
    const nine = ['1', '2', '3', '4', '5', '6', '7', '8', '9']
    expect(withAsset(nine, 'x')).toEqual(nine)
  })

  it('解绑只移除目标资产', () => {
    expect(withoutAsset(['a1', 'a2', 'a3'], 'a2')).toEqual(['a1', 'a3'])
    expect(withoutAsset(['a1'], 'a9')).toEqual(['a1'])
  })
})
