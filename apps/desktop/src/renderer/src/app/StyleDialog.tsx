import { useCallback, useEffect, useState } from 'react'
import { STYLE_CATEGORIES, STYLE_PRESETS } from '@dc/contracts'
import type { StoryStyle } from '@dc/contracts'
import { Button } from '../ui/primitives'
import { Modal, toast } from '../ui/feedback'
import { StylePicker } from './StylePicker'

/**
 * 全剧风格：读、改、展示三处共用。
 * 只有生图链路（人设图 / 阶段图 / 场景图 / 道具图）会用它，视频提示词不受影响。
 */
export function useStoryStyle(projectPath: string): {
  style: StoryStyle | null
  loading: boolean
  reload: () => void
  save: (style: StoryStyle) => Promise<boolean>
} {
  const [style, setStyle] = useState<StoryStyle | null>(null)
  const [loading, setLoading] = useState(false)

  const reload = useCallback(() => {
    if (!projectPath) return
    setLoading(true)
    void window.dc.storySetting.styleGet({ projectPath }).then((r) => {
      setLoading(false)
      if (r.ok) setStyle(r.data)
    })
  }, [projectPath])

  useEffect(() => {
    reload()
  }, [reload])

  const save = useCallback(
    async (next: StoryStyle): Promise<boolean> => {
      if (!projectPath) return false
      const r = await window.dc.storySetting.styleSet({ projectPath, style: next })
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return false
      }
      setStyle(r.data)
      return true
    },
    [projectPath]
  )

  return { style, loading, reload, save }
}

/** 一行风格状态 + 更换入口；点击打开选择器。 */
export function StyleBadge({
  style,
  onOpen
}: {
  style: StoryStyle | null
  onOpen: () => void
}): React.JSX.Element {
  return (
    <span className="style-badge">
      <span className="style-badge-label">全剧风格</span>
      <span className={style ? 'style-badge-value' : 'style-badge-value empty'}>{style?.name ?? '未选择'}</span>
      <button type="button" className="btn btn-ghost style-badge-btn" onClick={onOpen}>
        {style ? '更换' : '选择'}
      </button>
    </span>
  )
}

/** 风格选择弹窗：分类 + 搜索 + 收藏 + 可手改提示词。 */
export function StyleDialog({
  open,
  style,
  onClose,
  onSave
}: {
  open: boolean
  style: StoryStyle | null
  onClose: () => void
  onSave: (style: StoryStyle) => Promise<boolean> | void
}): React.JSX.Element {
  const [draft, setDraft] = useState<StoryStyle>(style ?? { id: 'custom', name: '自定义', prompt: '' })

  useEffect(() => {
    if (open) setDraft(style ?? { id: 'custom', name: '自定义', prompt: '' })
  }, [open, style])

  return (
    <Modal
      open={open}
      title="全剧风格"
      wide
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              if (!draft.prompt.trim()) {
                toast.warn('风格提示词不能为空')
                return
              }
              void Promise.resolve(onSave(draft)).then((ok) => {
                if (ok !== false) onClose()
              })
            }}
          >
            确认风格
          </Button>
        </>
      }
    >
      <StylePicker
        presets={STYLE_PRESETS}
        categories={STYLE_CATEGORIES}
        activeId={draft.id}
        onPick={(preset) => setDraft({ id: preset.id, name: preset.label, prompt: preset.prompt })}
      />

      <div className="style-draft">
        <div className="style-draft-head">
          <span className="section-title">风格提示词</span>
          <span className={draft.id === 'custom' ? 'tag' : 'tag tag-ok'}>{draft.id === 'custom' ? '自定义' : draft.name}</span>
        </div>
        <textarea
          className="input style-draft-text"
          rows={4}
          value={draft.prompt}
          placeholder="描述光线、色调、质感、镜头语言；不写具体人物"
          onChange={(e) => setDraft({ ...draft, id: 'custom', name: '自定义', prompt: e.target.value })}
        />
        <div className="row row-tight">
          <Button
            type="button"
            variant="ghost"
            onClick={async () => {
              const r = await window.dc.asset.pick({ multiple: false })
              if (r.ok && r.data[0]) setDraft({ ...draft, referencePath: r.data[0] })
            }}
          >
            风格参考图{draft.referencePath ? '（已选）' : ''}
          </Button>
          {draft.referencePath ? (
            <button type="button" className="link" onClick={() => setDraft({ ...draft, referencePath: undefined })}>
              移除
            </button>
          ) : null}
        </div>
      </div>
    </Modal>
  )
}
