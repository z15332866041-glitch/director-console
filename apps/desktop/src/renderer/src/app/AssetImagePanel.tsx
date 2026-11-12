import { useEffect, useMemo, useState } from 'react'
import { Button, Select } from '../ui/primitives'
import { confirmDialog, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import { baseName } from '../ui/format'
import { kindLabel } from './assetsWall'
import type { AssetImageLike, AssetLike } from './assetsWall'

/** 生成时可选画幅：第一项是项目比例，其余是常用覆盖 */
export const RATIO_OPTIONS = ['16:9', '9:16', '21:9', '3:4', '4:3', '1:1'] as const
export const SIZE_OPTIONS = ['1K', '2K', '4K'] as const

export type ImageSizeOption = (typeof SIZE_OPTIONS)[number]

function normalizeRatio(aspect: string | null | undefined): string {
  const raw = (aspect ?? '').trim()
  return (RATIO_OPTIONS as readonly string[]).includes(raw) ? raw : '16:9'
}

/**
 * 资产图片管理面板（人物 / 道具 / 场景 / 生成图共用一套）：
 * - 每张图 hover 出现「★ 设为标准」「✕ 删除」；标准图左上角有「标准」角标
 * - 顶部一次「上传图片」+ 生成用的「比例 / 分辨率」下拉
 * - 删除是软移除：只从 asset.images 摘掉，磁盘文件保留
 */
export function AssetImagePanel({
  projectPath,
  asset,
  prompt,
  projectAspect,
  episodeId,
  onChanged,
  disabled = false,
  hideGenerate = false
}: {
  projectPath: string
  asset: AssetLike
  /** 生成用的提示词（角色用外形，场景/道具用 features.prompt）；空则拒绝生成 */
  prompt?: string
  /** 项目画幅，作为比例下拉默认值 */
  projectAspect?: string | null
  episodeId?: string
  onChanged: () => void | Promise<void>
  disabled?: boolean
  /** 人物这类已有专门「生成设定图」入口的资产：面板只做图片管理，不再出第二个生成按钮 */
  hideGenerate?: boolean
}): React.JSX.Element {
  const defaultRatio = normalizeRatio(projectAspect)
  const [ratio, setRatio] = useState<string>(defaultRatio)
  const [size, setSize] = useState<ImageSizeOption>('2K')
  const [busy, setBusy] = useState<'upload' | 'generate' | string | null>(null)

  // 项目画幅变了（切项目/改项目设置）就跟着回到新默认值
  useEffect(() => {
    setRatio(defaultRatio)
  }, [defaultRatio])

  const images = asset.images
  const featurePrompt = typeof asset.features?.['prompt'] === 'string' ? asset.features['prompt'] : ''
  const generatePrompt = (prompt ?? '').trim() || featurePrompt.trim()

  /** 标准图 = 打了 viewRole=main 的那张；都没打则后端 latestEntry 取最后一张，UI 对齐同一规则 */
  const mainPath = useMemo(() => {
    const marked = [...images].reverse().find((img) => img.viewRole === 'main')
    return marked?.path ?? images[images.length - 1]?.path ?? null
  }, [images])

  const patchImages = async (): Promise<void> => {
    await onChanged()
  }

  const setMain = async (img: AssetImageLike): Promise<void> => {
    if (img.path === mainPath || busy) return
    setBusy(img.path)
    const r = await window.dc.asset.setMainImage({ projectPath, assetId: asset.id, path: img.path })
    setBusy(null)
    if (r.ok) {
      toast.ok('已设为标准图')
      await patchImages()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const removeImage = async (img: AssetImageLike): Promise<void> => {
    if (busy) return
    const ok = await confirmDialog(
      '删除图片',
      `删除「${baseName(img.path)}」？仅从资产移除，磁盘文件保留（需要时可以再手工上传或找回）。`
    )
    if (!ok) return
    setBusy(img.path)
    const r = await window.dc.asset.removeImage({ projectPath, assetId: asset.id, path: img.path })
    setBusy(null)
    if (r.ok) {
      toast.ok(r.data.message)
      await patchImages()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const upload = async (): Promise<void> => {
    if (busy) return
    setBusy('upload')
    // 不传 sourcePath：主进程弹系统选图框
    const r = await window.dc.asset.uploadImage({ projectPath, assetId: asset.id })
    setBusy(null)
    if (r.ok) {
      toast.ok(r.data.message)
      await patchImages()
    } else if (r.error.code === 'VALIDATION' && r.error.message.includes('未选择图片')) {
      toast.warn('已取消选图')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generate = async (): Promise<void> => {
    if (busy) return
    if (!generatePrompt) {
      toast.warn('先填提示词再生成（角色填外形提示词，场景/道具填提示词）')
      return
    }
    setBusy('generate')
    const r = await window.dc.asset.generate({
      projectPath,
      prompt: generatePrompt,
      kind: asset.kind as 'generated' | 'character' | 'scene' | 'prop',
      name: asset.name,
      ratio,
      size,
      ...(episodeId ? { episodeId } : {})
    })
    setBusy(null)
    if (r.ok) {
      toast.ok(`已生成「${asset.name}」新图（${ratio} · ${size}）`)
      await patchImages()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  return (
    <div className="asset-img-panel" data-testid="asset-img-panel" data-asset-name={asset.name}>
      <div className="asset-img-head">
        <div className="section-title">
          图片（{images.length}）· {kindLabel(asset.kind)}
        </div>
        <span className="muted small">标准图 = 生成/参考时优先使用的那张</span>
      </div>

      <div className="asset-img-toolbar">
        <Button
          type="button"
          variant="ghost"
          onClick={() => void upload()}
          disabled={disabled || busy !== null}
          data-testid="asset-img-upload"
        >
          {busy === 'upload' ? '上传中…' : '上传图片'}
        </Button>
        {hideGenerate ? null : (
          <>
            <label className="asset-img-field">
              <span>比例</span>
              <Select
                value={ratio}
                onChange={(e) => setRatio(e.target.value)}
                disabled={disabled || busy !== null}
                data-testid="asset-img-ratio"
                aria-label="生成比例"
              >
                {/* 项目比例排第一并加「项目」后缀，用户能看出默认值来自项目设置 */}
                {RATIO_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                    {option === defaultRatio ? '（项目）' : ''}
                  </option>
                ))}
              </Select>
            </label>
            <label className="asset-img-field">
              <span>分辨率</span>
              <Select
                value={size}
                onChange={(e) => setSize(e.target.value as ImageSizeOption)}
                disabled={disabled || busy !== null}
                data-testid="asset-img-size"
                aria-label="生成分辨率"
              >
                {SIZE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </Select>
            </label>
            <Button
              type="button"
              variant="primary"
              onClick={() => void generate()}
              disabled={disabled || busy !== null || !generatePrompt}
              title={generatePrompt ? `用 ${ratio} · ${size} 生成一张新图` : '先填提示词'}
              data-testid="asset-img-generate"
            >
              {busy === 'generate' ? '生成中…' : '生成一张'}
            </Button>
          </>
        )}
      </div>

      {images.length === 0 ? (
        <p className="inline-note">
          {hideGenerate ? '还没有图片：可以手动上传本地图片。' : '还没有图片：可以上传本地图片，或用上面的按钮生成一张。'}
        </p>
      ) : (
        <div className="asset-img-grid">
          {images.map((img, i) => {
            const isMain = img.path === mainPath
            const acting = busy === img.path
            return (
              <div
                key={img.path}
                className={isMain ? 'asset-img main' : 'asset-img'}
                data-main={isMain ? 'true' : 'false'}
                data-img-index={i + 1}
                title={img.path}
              >
                <img src={mediaUrl(img.path)} alt={`${asset.name} 第 ${i + 1} 张`} loading="lazy" />
                {isMain ? (
                  <span className="asset-img-badge" data-testid="asset-img-main-badge">
                    标准
                  </span>
                ) : null}
                <div className="asset-img-actions">
                  <button
                    type="button"
                    className={isMain ? 'asset-img-act on' : 'asset-img-act'}
                    data-img-act="set-main"
                    onClick={() => void setMain(img)}
                    disabled={isMain || disabled || acting}
                    title={isMain ? '已经是标准图' : '设为标准图'}
                  >
                    ★ 设为标准
                  </button>
                  <button
                    type="button"
                    className="asset-img-act danger"
                    data-img-act="delete"
                    onClick={() => void removeImage(img)}
                    disabled={disabled || acting}
                    title="仅从资产移除，磁盘文件保留"
                  >
                    ✕ 删除
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
      <p className="inline-note">删除只从资产移除，磁盘文件保留（防止误删后无法找回）。</p>
    </div>
  )
}
