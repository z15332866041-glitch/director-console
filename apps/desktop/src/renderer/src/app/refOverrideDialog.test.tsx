import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AssetLike } from './assetsWall'
import { RefOverrideDialog } from './RefOverrideDialog'

const ASSETS: AssetLike[] = [
  {
    id: 'c-1',
    kind: 'character',
    name: '赵建飞',
    status: 'ready',
    images: [
      { path: '资产/character/A.png', phaseId: 'A' },
      { path: '资产/character/B.png', phaseId: 'B' }
    ],
    features: {
      phases: [
        { id: 'A', name: '常态', order: 0, prompt: '深灰夹克' },
        { id: 'B', name: '受伤', order: 1, parentId: 'A', prompt: '左脸擦伤', trigger: '受伤' }
      ]
    }
  },
  { id: 's-1', kind: 'scene', name: '客厅', status: 'ready', images: [{ path: '资产/scene/客厅.png' }] },
  { id: 'p-1', kind: 'prop', name: '搪瓷缸', status: 'ready', images: [{ path: '资产/prop/搪瓷缸.png' }] }
]

describe('RefOverrideDialog', () => {
  it('资产按 人物/场景/道具 分组，阶段名可展开，已选列表按顺序显示', () => {
    const html = renderToStaticMarkup(
      <RefOverrideDialog
        open
        segmentNo={3}
        assets={ASSETS}
        value={[
          { assetId: 's-1', name: '客厅', path: '资产/scene/客厅.png' },
          { assetId: 'c-1', name: '赵建飞', path: '资产/character/B.png', phaseId: 'B' }
        ]}
        maxImages={9}
        busy={false}
        onCancel={() => undefined}
        onSave={() => undefined}
      />
    )
    expect(html).toContain('第 3 段 · 手动参考图')
    expect(html).toContain('已选 2/9')
    expect(html).toContain('人物')
    expect(html).toContain('场景')
    expect(html).toContain('道具')
    expect(html).toContain('常态')
    expect(html).toContain('受伤')
    // 资产名可展开/收起阶段（默认展开）
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('data-ref-asset-toggle="赵建飞"')
    expect(html).toContain('赵建飞')
    expect(html).toContain('客厅')
    expect(html).toContain('搪瓷缸')
    // 已选顺序：1 客厅 → 2 赵建飞
    expect(html.indexOf('data-ref-row="资产/scene/客厅.png"')).toBeLessThan(
      html.indexOf('data-ref-row="资产/character/B.png"')
    )
    expect(html).toContain('保存（2 张）')
  })

  it('空选择时保存不可用，并给出空状态', () => {
    const html = renderToStaticMarkup(
      <RefOverrideDialog
        open
        segmentNo={1}
        assets={ASSETS}
        value={[]}
        maxImages={9}
        busy={false}
        onCancel={() => undefined}
        onSave={() => undefined}
      />
    )
    expect(html).toContain('已选 0/9')
    expect(html).toContain('保存（0 张）')
    expect(html).toContain('disabled')
  })

  it('关闭时不渲染内容', () => {
    const html = renderToStaticMarkup(
      <RefOverrideDialog
        open={false}
        segmentNo={1}
        assets={ASSETS}
        value={[]}
        maxImages={9}
        busy={false}
        onCancel={() => undefined}
        onSave={() => undefined}
      />
    )
    expect(html).toBe('')
  })
})
