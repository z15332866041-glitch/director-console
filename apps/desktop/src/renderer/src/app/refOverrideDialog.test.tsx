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
  it('顶部已选 chip 按顺序显示、可拖动移除；左侧分类 + 右侧紧凑缩略图', () => {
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
    expect(html).toContain('modal-wide')
    expect(html).toContain('已选补充 2/9')
    expect(html).toContain('自动结果始终保留')
    // 顶部 chip 顺序：1 客厅 → 2 赵建飞；可拖动、可 × 移除
    expect(html.indexOf('data-ref-row="资产/scene/客厅.png"')).toBeLessThan(
      html.indexOf('data-ref-row="资产/character/B.png"')
    )
    expect(html).toContain('draggable="true"')
    expect(html).toContain('移除 客厅')
    // 左侧 人物 / 场景 / 道具 竖排分类；默认人物分类展示阶段缩略图
    expect(html).toContain('data-ref-cat="character"')
    expect(html).toContain('data-ref-cat="scene"')
    expect(html).toContain('data-ref-cat="prop"')
    expect(html).toContain('role="tab"')
    expect(html).toContain('data-ref-group="character"')
    expect(html).toContain('常态')
    expect(html).toContain('受伤')
    expect(html).toContain('data-ref-tile="资产/character/A.png"')
    // 缩略图下名称一行
    expect(html).toContain('ref-tile-name')
    expect(html).toContain('保存补充（2 张）')
  })

  it('空选择时保存不可用，并给出补充图空状态', () => {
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
    expect(html).toContain('已选补充 0/9')
    expect(html).toContain('还没有补充图')
    expect(html).toContain('保存补充（0 张）')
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
