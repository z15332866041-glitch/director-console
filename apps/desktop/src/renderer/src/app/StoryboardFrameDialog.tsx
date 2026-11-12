import { useEffect, useMemo, useState } from 'react'
import type { ShotBoardView } from '@dc/contracts'
import { Button } from '../ui/primitives'
import { Modal, toast } from '../ui/feedback'
import { mediaUrl } from '../ui/media'
import { OVERRIDE_KIND_LABEL } from './refOverride'
import type { AssetLike } from './assetsWall'

export interface StoryboardFrameShot {
  shotId: string
  segmentNo: number
  shotNo: number
  size: string | null
  durSec: number
}

type RefKind = 'scene' | 'character' | 'prop'

const KIND_TABS: { key: 'all' | RefKind; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'scene', label: '场景' },
  { key: 'character', label: '人物' },
  { key: 'prop', label: '道具' }
]

function kindOf(asset: AssetLike): RefKind | null {
  return asset.kind === 'scene' || asset.kind === 'character' || asset.kind === 'prop' ? asset.kind : null
}

function coverOf(asset: AssetLike): string | null {
  return asset.images[0]?.path ?? null
}

/**
 * 单镜头「分镜图」弹窗：开启后该镜从整段生成中剥离，单独用这张首帧图生成。
 * 只影响该镜头，所属段的参考图保持不变。
 */
export function StoryboardFrameDialog({
  open,
  projectPath,
  shot,
  assets,
  onClose,
  onChanged
}: {
  open: boolean
  projectPath: string
  shot: StoryboardFrameShot | null
  assets: AssetLike[]
  onClose: () => void
  onChanged?: () => void
}): React.JSX.Element {
  const [view, setView] = useState<ShotBoardView | null>(null)
  const [prompt, setPrompt] = useState('')
  const [count, setCount] = useState(1)
  const [selectedRefs, setSelectedRefs] = useState<string[]>([])
  const [pickedDraft, setPickedDraft] = useState<string | null>(null)
  const [kind, setKind] = useState<'all' | RefKind>('all')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [drafting, setDrafting] = useState(false)

  const shotId = shot?.shotId ?? ''

  useEffect(() => {
    if (!open || !shotId) return
    let alive = true
    setLoading(true)
    void window.dc.storyboardFrame.get({ projectPath, shotId }).then((r) => {
      if (!alive) return
      setLoading(false)
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return
      }
      const next = r.data as ShotBoardView
      setView(next)
      setPrompt(next.prompt ?? '')
      setSelectedRefs(next.refAssetIds)
      setPickedDraft(next.pickedPath)
      setCount(1)
      setKind('all')
    })
    return () => {
      alive = false
    }
  }, [open, projectPath, shotId])

  const refAssets = useMemo(
    () => assets.filter((asset) => kindOf(asset) !== null && coverOf(asset) !== null),
    [assets]
  )
  const visibleAssets = useMemo(
    () => (kind === 'all' ? refAssets : refAssets.filter((asset) => asset.kind === kind)),
    [refAssets, kind]
  )

  const enabled = view?.enabled === true
  const candidates = view?.candidates ?? []

  const updateView = (next: ShotBoardView): void => {
    setView(next)
    setPrompt((cur) => (next.prompt === null || next.prompt === cur ? cur : next.prompt))
    setSelectedRefs(next.refAssetIds)
    setPickedDraft(next.pickedPath)
    onChanged?.()
  }

  const toggleEnabled = async (next: boolean): Promise<void> => {
    if (!shot) return
    setBusy(true)
    const r = await window.dc.storyboardFrame.setEnabled({ projectPath, shotId, enabled: next })
    setBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    updateView(r.data as ShotBoardView)
    toast.ok(
      next
        ? `已开启分镜图：本镜将从第 ${shot.segmentNo} 段剥离，单独生成`
        : `已关闭分镜图：本镜回到第 ${shot.segmentNo} 段整段生成`
    )
  }

  const toggleRef = async (assetId: string): Promise<void> => {
    if (!shot) return
    const next = selectedRefs.includes(assetId)
      ? selectedRefs.filter((id) => id !== assetId)
      : [...selectedRefs, assetId]
    setBusy(true)
    const r = await window.dc.storyboardFrame.setRefs({ projectPath, shotId, assetIds: next })
    setBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    updateView(r.data as ShotBoardView)
  }

  const draftWithAi = async (): Promise<void> => {
    if (!shot) return
    setDrafting(true)
    const r = await window.dc.storyboardFrame.draftPrompt({ projectPath, shotId, idea: prompt })
    setDrafting(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    // 只填进输入框，不自动保存（用户可改）
    setPrompt(r.data.prompt)
    toast.ok('AI 已写好画面描述，可直接修改后再生成')
  }

  const generate = async (): Promise<void> => {
    if (!shot) return
    if (!prompt.trim()) {
      toast.warn('先写分镜图提示词，或点「AI 帮我写」')
      return
    }
    setGenerating(true)
    const saved = await window.dc.storyboardFrame.savePrompt({ projectPath, shotId, prompt })
    if (!saved.ok) {
      setGenerating(false)
      toast.error(`${saved.error.code}: ${saved.error.message}`)
      return
    }
    setView(saved.data as ShotBoardView)
    const r = await window.dc.storyboardFrame.generate({ projectPath, shotId, count })
    setGenerating(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    const next = r.data as ShotBoardView
    setView(next)
    setSelectedRefs(next.refAssetIds)
    if (next.notice) toast.warn(next.notice)
    else toast.ok(`已抽 ${count} 张候选，点一张选中后「确认使用」`)
  }

  const confirmUse = async (): Promise<void> => {
    if (!shot || !pickedDraft) return
    setBusy(true)
    if (prompt.trim() !== (view?.prompt ?? '')) {
      const saved = await window.dc.storyboardFrame.savePrompt({ projectPath, shotId, prompt })
      if (!saved.ok) {
        setBusy(false)
        toast.error(`${saved.error.code}: ${saved.error.message}`)
        return
      }
    }
    const picked = await window.dc.storyboardFrame.pick({ projectPath, shotId, path: pickedDraft })
    if (!picked.ok) {
      setBusy(false)
      toast.error(`${picked.error.code}: ${picked.error.message}`)
      return
    }
    const applied = await window.dc.storyboardFrame.apply({ projectPath, shotId })
    setBusy(false)
    if (!applied.ok) {
      toast.error(`${applied.error.code}: ${applied.error.message}`)
      return
    }
    updateView(applied.data as ShotBoardView)
    toast.ok(`已确认第 ${shot.segmentNo} 段镜 ${shot.shotNo} 的分镜图，该镜已改为单独生成`)
    onClose()
  }

  return (
    <Modal
      open={open && shot !== null}
      wide
      title={shot ? `镜头 ${shot.shotNo} · ${shot.size || '未填景别'} · ${shot.durSec}s` : '分镜图'}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy || generating}>
            取消
          </Button>
          <Button
            type="button"
            variant="primary"
            data-board-confirm
            disabled={busy || generating || !pickedDraft}
            onClick={() => void confirmUse()}
          >
            {busy ? '保存中…' : '确认使用'}
          </Button>
        </>
      }
    >
      <div className="sb-dialog" data-storyboard-frame-dialog={shot?.shotId ?? ''}>
        <div className="sb-head">
          <label className="settings-switch sb-switch" title="开启后本镜从整段生成中剥离，单独生成">
            <input
              type="checkbox"
              checked={enabled}
              disabled={loading || busy || generating}
              onChange={() => void toggleEnabled(!enabled)}
              aria-label="启用分镜图"
            />
            <span className="settings-switch-track">
              <span className="settings-switch-thumb" />
            </span>
            <span>启用分镜图</span>
          </label>
          <span className={enabled ? 'tag tag-ok' : 'tag'}>{enabled ? '已从整段剥离' : '默认关闭'}</span>
          <p className="sb-note">
            {enabled && shot
              ? `启用后本镜将从第 ${shot.segmentNo} 段剥离，单独生成；该段其余镜头与参考图保持不变。`
              : '开启后本镜会从整段生成中剥离，用这张首帧图单独生成；该段参考图不受影响。'}
          </p>
        </div>

        {loading ? <p className="muted">读取分镜图状态…</p> : null}

        <div className="sb-section">
          <div className="section-title">参考图（已选 {selectedRefs.length} 张）</div>
          <p className="muted small">分镜图可以代替场景 + 大部分人物，通常不必全选；这里额外的图会排在分镜图之后。</p>
          <div className="chips" role="tablist" aria-label="参考图分类">
            {KIND_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={kind === tab.key ? 'chip on' : 'chip'}
                aria-pressed={kind === tab.key}
                data-sb-ref-tab={tab.key}
                onClick={() => setKind(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {visibleAssets.length === 0 ? (
            <p className="ref-empty">资产库还没有可用的场景/人物/道具图，先到资产页生成。</p>
          ) : (
            <div className="sb-assets" data-sb-assets>
              {visibleAssets.map((asset) => {
                const cover = coverOf(asset)!
                const selected = selectedRefs.includes(asset.id)
                return (
                  <button
                    key={asset.id}
                    type="button"
                    className={selected ? 'sb-asset on' : 'sb-asset'}
                    aria-pressed={selected}
                    data-sb-asset={asset.id}
                    disabled={busy || generating}
                    title={`${OVERRIDE_KIND_LABEL[kindOf(asset)!]} · ${asset.name}`}
                    onClick={() => void toggleRef(asset.id)}
                  >
                    <img src={mediaUrl(cover)} alt={asset.name} loading="lazy" />
                    <span className="sb-asset-name">{asset.name}</span>
                    <span className="sb-asset-kind">{OVERRIDE_KIND_LABEL[kindOf(asset)!]}</span>
                    {selected ? <span className="sb-asset-check">✓</span> : null}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className="sb-section">
          <div className="sb-line">
            <div className="section-title">分镜图提示词（画面描述，不写运镜/台词口型）</div>
            <Button type="button" variant="ghost" data-sb-draft onClick={() => void draftWithAi()} disabled={drafting || generating}>
              {drafting ? 'AI 写中…' : 'AI 帮我写'}
            </Button>
          </div>
          <textarea
            className="prompt-editor sb-prompt"
            rows={5}
            placeholder="例如：1990年代北方小城客厅，午后窗光斜照，男人站在木沙发旁回头，中景，暖黄色调，写实电影质感"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            spellCheck={false}
          />
        </div>

        <div className="sb-section">
          <div className="sb-line">
            <div className="section-title">生成候选</div>
            <span className="muted small">候选保留最近 30 张</span>
          </div>
          <div className="sb-count">
            <span>张数</span>
            <input
              type="range"
              min={1}
              max={5}
              step={1}
              value={count}
              data-sb-count
              onChange={(e) => setCount(Number(e.target.value))}
              aria-label="一次生成张数"
            />
            <b>{count}</b>
            <Button type="button" variant="primary" data-sb-generate onClick={() => void generate()} disabled={generating || busy}>
              {generating ? '生成中…' : '生成'}
            </Button>
          </div>
          {candidates.length === 0 ? (
            <p className="ref-empty">还没有候选图：写好提示词后点「生成」。</p>
          ) : (
            <div className="sb-candidates" data-sb-candidates>
              {candidates.map((candidate) => {
                const selected = pickedDraft === candidate.path
                return (
                  <button
                    key={`${candidate.path}-${candidate.createdAt}`}
                    type="button"
                    className={selected ? 'sb-candidate on' : 'sb-candidate'}
                    aria-pressed={selected}
                    data-sb-candidate={candidate.path}
                    onClick={() => setPickedDraft(candidate.path)}
                  >
                    <img src={mediaUrl(candidate.path)} alt="分镜图候选" loading="lazy" />
                    {selected ? <span className="sb-candidate-check">✓</span> : null}
                  </button>
                )
              })}
            </div>
          )}
          <p className="muted small">
            {pickedDraft ? '已选 1 张，点「确认使用」后本镜按这张首帧图单独生成。' : '点一张候选图选中（再点「确认使用」）。'}
          </p>
        </div>
      </div>
    </Modal>
  )
}
