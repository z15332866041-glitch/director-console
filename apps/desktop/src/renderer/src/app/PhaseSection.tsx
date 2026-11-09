import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Button, Input } from '../ui/primitives'
import { mediaUrl } from '../ui/media'
import { confirmDialog, toast } from '../ui/feedback'
import {
  buildPhaseForest,
  childCountOf,
  latestImageOfPhase,
  newPhase,
  phaseGenerationBlocker,
  promptSummary,
  toPhaseDrafts
} from './assetPhases'
import type { PhaseNode } from './assetPhases'
import type { AssetImageLike, AssetPhaseLike } from './assetsWall'

interface PhaseFormState {
  mode: 'add' | 'edit'
  parentId?: string
  phaseId?: string
  name: string
  prompt: string
  trigger: string
}

/** 阶段树：缩进层级 + 小按钮；根阶段 → 子阶段可折叠，深度不限。 */
export function PhaseSection({
  projectPath,
  episodeId,
  assetId,
  kind,
  name,
  phases,
  images,
  coverPhaseId,
  onChanged
}: {
  projectPath: string
  /** 只用于生图用量台账归属；不传 = 无集上下文 */
  episodeId?: string
  assetId: string
  kind: 'character' | 'scene'
  name: string
  phases: AssetPhaseLike[]
  images: AssetImageLike[]
  coverPhaseId?: string
  onChanged: () => void | Promise<void>
}): React.JSX.Element {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const [form, setForm] = useState<PhaseFormState | null>(null)
  /** 正在保存 / 正在生成某阶段 / 正在整树生成；互斥，避免串行队列被点乱 */
  const [busy, setBusy] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ index: number; total: number; phaseName: string } | null>(null)

  const forest = buildPhaseForest(phases, images)
  const generating = busy === 'tree' || (busy !== null && busy !== 'save')

  useEffect(() => {
    return window.dc.asset.onProgress((payload) => {
      const data = payload as {
        scope?: string
        index?: number
        total?: number
        phaseName?: string
      }
      if (data.scope !== 'assetPhases' || !data.index || !data.total) return
      setProgress({ index: data.index, total: data.total, phaseName: data.phaseName ?? '' })
    })
  }, [])

  const save = async (next: AssetPhaseLike[], cover: string | null, message: string): Promise<boolean> => {
    setBusy('save')
    const r = await window.dc.asset.savePhases({
      projectPath,
      assetId,
      phases: toPhaseDrafts(next),
      coverPhaseId: cover
    })
    setBusy(null)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return false
    }
    toast.ok(message)
    await onChanged()
    return true
  }

  const startAdd = (parentId?: string): void => {
    setForm({ mode: 'add', ...(parentId ? { parentId } : {}), name: '', prompt: '', trigger: '' })
  }

  const startEdit = (phase: AssetPhaseLike): void => {
    setForm({
      mode: 'edit',
      phaseId: phase.id,
      name: phase.name,
      prompt: phase.prompt ?? '',
      trigger: phase.trigger ?? ''
    })
  }

  const submitForm = async (): Promise<void> => {
    if (!form) return
    if (!form.name.trim()) {
      toast.warn('先填阶段名')
      return
    }
    if (!form.prompt.trim()) {
      toast.warn('先填阶段提示词')
      return
    }
    if (form.mode === 'add') {
      const phase = newPhase(form.name, form.prompt, form.parentId, form.trigger)
      const ok = await save([...phases, phase], coverPhaseId ?? null, `已添加阶段「${phase.name}」`)
      if (ok) setForm(null)
      return
    }
    const next = phases.map((phase) =>
      phase.id === form.phaseId
        ? {
            ...phase,
            name: form.name.trim(),
            prompt: form.prompt.trim(),
            trigger: form.trigger.trim() || undefined
          }
        : phase
    )
    const ok = await save(next, coverPhaseId ?? null, '阶段已保存')
    if (ok) setForm(null)
  }

  const removePhase = async (phase: AssetPhaseLike): Promise<void> => {
    if (childCountOf(phases, phase.id) > 0) {
      toast.warn(`「${phase.name}」还有子阶段，先删除子阶段`)
      return
    }
    const ok = await confirmDialog('删除阶段', `删除「${phase.name}」？它的图会保留在「未分组」，不删文件。`)
    if (!ok) return
    const next = phases.filter((item) => item.id !== phase.id)
    const cover = coverPhaseId === phase.id ? null : (coverPhaseId ?? null)
    await save(next, cover, `已删除阶段「${phase.name}」`)
  }

  const setCover = async (phase: AssetPhaseLike): Promise<void> => {
    await save(phases, phase.id, `已把「${phase.name}」设为封面`)
  }

  const generateOne = async (phase: AssetPhaseLike): Promise<void> => {
    if (generating) return
    const blocker = phaseGenerationBlocker(phases, phase, images)
    if (blocker) {
      toast.warn(blocker)
      return
    }
    setBusy(phase.id)
    setProgress(null)
    const r = await window.dc.asset.generatePhase({
      projectPath,
      kind,
      name,
      phaseId: phase.id,
      ...(episodeId ? { episodeId } : {})
    })
    setBusy(null)
    if (r.ok) {
      toast.ok(`已生成「${phase.name}」`)
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generateTree = async (): Promise<void> => {
    if (generating || phases.length === 0) return
    setBusy('tree')
    setProgress(null)
    const r = await window.dc.asset.generatePhaseTree({
      projectPath,
      kind,
      name,
      ...(episodeId ? { episodeId } : {})
    })
    setBusy(null)
    setProgress(null)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    const { generated, failed, skipped, total } = r.data
    if (failed > 0) toast.warn(`整树生成：成功 ${generated} / 跳过 ${skipped} / 失败 ${failed}（共 ${total}）`)
    else toast.ok(`整树生成完成：成功 ${generated} / 跳过 ${skipped}（共 ${total}）`)
    await onChanged()
  }

  const renderNode = (node: PhaseNode): ReactNode => {
    const phase = node.phase
    const blocker = phaseGenerationBlocker(phases, phase, images)
    const isCollapsed = collapsed.has(phase.id)
    const latest = latestImageOfPhase(images, phase.id)
    const editing = form?.mode === 'edit' && form.phaseId === phase.id
    const addingChild = form?.mode === 'add' && form.parentId === phase.id
    return (
      <div key={phase.id} className="phase-node" data-phase-id={phase.id} data-phase-name={phase.name}>
        <div className="phase-row" style={{ paddingLeft: node.depth * 14 }}>
          {node.children.length > 0 ? (
            <button
              type="button"
              className="phase-caret"
              aria-label={isCollapsed ? '展开子阶段' : '折叠子阶段'}
              onClick={() =>
                setCollapsed((prev) => {
                  const next = new Set(prev)
                  if (next.has(phase.id)) next.delete(phase.id)
                  else next.add(phase.id)
                  return next
                })
              }
            >
              {isCollapsed ? '▸' : '▾'}
            </button>
          ) : (
            <span className="phase-caret" />
          )}
          <span className="phase-name" title={phase.name}>
            {phase.name}
          </span>
          <span className="phase-parent">{node.parentName ? `父：${node.parentName}` : '根阶段'}</span>
          {coverPhaseId === phase.id ? <span className="phase-cover">封面</span> : null}
          <span className="phase-thumb" title={latest?.path ?? '待生成'}>
            {latest ? <img src={mediaUrl(latest.path)} alt={`${name} ${phase.name}`} loading="lazy" /> : '待生成'}
          </span>
        </div>
        <div className="phase-prompt" title={phase.prompt}>
          {promptSummary(phase.prompt)}
        </div>
        <div className="phase-actions">
          <Button
            type="button"
            variant="ghost"
            data-phase-action="generate"
            disabled={busy !== null || Boolean(blocker)}
            title={blocker ?? `生成阶段「${phase.name}」`}
            onClick={() => void generateOne(phase)}
          >
            {busy === phase.id ? '生成中…' : '生成'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            data-phase-action="add-child"
            disabled={busy !== null}
            onClick={() => startAdd(phase.id)}
          >
            ＋子
          </Button>
          <Button type="button" variant="ghost" data-phase-action="rename" disabled={busy !== null} onClick={() => startEdit(phase)}>
            改
          </Button>
          <Button
            type="button"
            variant="ghost"
            data-phase-action="cover"
            disabled={busy !== null || !node.hasImage || coverPhaseId === phase.id}
            title="设为卡片封面"
            onClick={() => void setCover(phase)}
          >
            封面
          </Button>
          <Button
            type="button"
            variant="ghost"
            data-phase-action="delete"
            disabled={busy !== null}
            onClick={() => void removePhase(phase)}
          >
            删
          </Button>
        </div>
        {blocker ? <div className="inline-error">{blocker}</div> : null}
        {node.images.length > 0 ? (
          <div className="phase-images">
            {node.images.map((img, index) => (
              <span key={`${img.path}-${index}`} className="phase-image" title={`${phase.name} · ${img.path}`}>
                <img src={mediaUrl(img.path)} alt={`${name} ${phase.name} 第 ${index + 1} 张`} loading="lazy" />
              </span>
            ))}
          </div>
        ) : null}
        {editing ? formRow('edit') : null}
        {addingChild ? formRow('add') : null}
        {!isCollapsed ? node.children.map((child) => renderNode(child)) : null}
      </div>
    )
  }

  const formRow = (mode: 'add' | 'edit'): React.JSX.Element => (
    <div className="phase-form" data-phase-form={mode}>
      <Input
        data-phase-field="name"
        placeholder="阶段名"
        value={form?.name ?? ''}
        onChange={(e) => setForm((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
        style={{ minWidth: 100 }}
      />
      <Input
        data-phase-field="prompt"
        placeholder="提示词（本阶段相对父阶段的变化）"
        value={form?.prompt ?? ''}
        onChange={(e) => setForm((prev) => (prev ? { ...prev, prompt: e.target.value } : prev))}
        style={{ minWidth: 160 }}
      />
      <Input
        data-phase-field="trigger"
        placeholder="触发词（可空）"
        value={form?.trigger ?? ''}
        onChange={(e) => setForm((prev) => (prev ? { ...prev, trigger: e.target.value } : prev))}
        style={{ minWidth: 100 }}
      />
      <Button type="button" variant="primary" data-phase-action="save-form" disabled={busy !== null} onClick={() => void submitForm()}>
        {busy === 'save' ? '保存中…' : mode === 'add' ? '添加' : '保存'}
      </Button>
      <Button type="button" variant="ghost" data-phase-action="cancel-form" disabled={busy !== null} onClick={() => setForm(null)}>
        取消
      </Button>
    </div>
  )

  return (
    <div className="phase-section" data-testid="phase-section" data-asset-id={assetId} data-kind={kind}>
      <div className="phase-head">
        <div className="section-title">阶段树（{phases.length}）</div>
        <span style={{ flex: 1 }} />
        <Button
          type="button"
          variant="ghost"
          data-phase-action="add-root"
          disabled={busy !== null}
          onClick={() => startAdd(undefined)}
        >
          ＋ 根阶段
        </Button>
        <Button
          type="button"
          variant="ghost"
          data-phase-action="generate-tree"
          disabled={busy !== null || phases.length === 0}
          title="按阶段树串行生成：先根后子，已有图的阶段跳过"
          onClick={() => void generateTree()}
        >
          {busy === 'tree' ? '生成整树中…' : '一键生成整棵树'}
        </Button>
      </div>
      {progress ? (
        <div className="phase-progress" data-phase-progress>
          生成中 {progress.index}/{progress.total}：{progress.phaseName}
        </div>
      ) : null}
      {forest.roots.map((node) => renderNode(node))}
      {form?.mode === 'add' && !form.parentId ? formRow('add') : null}
      {forest.unassigned.length > 0 ? (
        <div className="phase-unassigned" data-phase-unassigned>
          <div className="section-title">未分组（{forest.unassigned.length}）</div>
          <div className="phase-images">
            {forest.unassigned.map((img, index) => (
              <span key={`${img.path}-${index}`} className="phase-image" title={img.path}>
                <img src={mediaUrl(img.path)} alt={`${name} 未分组第 ${index + 1} 张`} loading="lazy" />
              </span>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  )
}
