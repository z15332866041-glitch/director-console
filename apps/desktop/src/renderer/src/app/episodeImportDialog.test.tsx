import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EpisodeImportDialog } from './EpisodeImportDialog'

describe('EpisodeImportDialog', () => {
  it('lists every recognized episode with editable title, chars and delete action', () => {
    const html = renderToStaticMarkup(
      <EpisodeImportDialog
        open
        busy={false}
        initialRows={[
          { no: 1, title: '开端', chars: 1200, text: 'a' },
          { no: 2, title: '对峙', chars: 980, text: 'b' },
          { no: 3, title: '结局', chars: 2100, text: 'c' }
        ]}
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />
    )
    expect(html).toContain('确认导入分集')
    expect(html).toContain('第 01 集')
    expect(html).toContain('第 02 集')
    expect(html).toContain('第 03 集')
    expect(html).toContain('开端')
    expect(html).toContain('对峙')
    expect(html).toContain('结局')
    expect(html).toContain('1200 字')
    expect(html).toContain('确认导入（3 集）')
    // 每集一行删除；取消不写库
    expect(html.match(/删除这一集/g)).toHaveLength(3)
    expect(html).toContain('取消')
    expect(html).not.toContain('至少保留一集')
  })

  it('renders one selection checkbox per episode and a disabled merge action until 2 are picked', () => {
    const html = renderToStaticMarkup(
      <EpisodeImportDialog
        open
        busy={false}
        initialRows={[
          { no: 1, title: '开端', chars: 1200, text: 'a' },
          { no: 2, title: '对峙', chars: 980, text: 'b' },
          { no: 3, title: '结局', chars: 2100, text: 'c' }
        ]}
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />
    )
    expect(html.match(/type="checkbox"/g)).toHaveLength(3)
    expect(html).toContain('选择第 1 集')
    expect(html).toContain('合并所选集（0）')
    // 没勾选时合并按钮禁用（disabled 属性由 React 渲染成空串）
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>合并所选集（0）<\/button>/)
    expect(html).toContain('勾选 2 集及以上可合并')
  })

  it('blocks confirm and shows a Chinese conflict when the same episode number repeats', () => {
    const html = renderToStaticMarkup(
      <EpisodeImportDialog
        open
        busy={false}
        initialRows={[
          { no: 1, title: '开端', chars: 10, text: 'a' },
          { no: 1, title: '合并进来的第二集', chars: 20, text: 'b' }
        ]}
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />
    )
    expect(html).toContain('集号冲突')
    expect(html).toContain('第 01 集重复')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>确认导入（2 集）<\/button>/)
  })

  it('renders the empty-guard when every row was deleted', () => {
    const html = renderToStaticMarkup(
      <EpisodeImportDialog open busy={false} initialRows={[]} onCancel={() => undefined} onConfirm={() => undefined} />
    )
    expect(html).toContain('至少保留一集')
    expect(html).toContain('确认导入（0 集）')
  })
})
