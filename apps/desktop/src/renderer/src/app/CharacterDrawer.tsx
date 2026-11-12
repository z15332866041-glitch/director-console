import { useEffect, useRef, useState } from 'react'
import { Button, Input, Select } from '../ui/primitives'
import { confirmDialog, toast } from '../ui/feedback'
import { useEpisode } from './EpisodeContext'
import { mediaUrl } from '../ui/media'
import { baseName } from '../ui/format'
import { Drawer } from '../ui/wallUi'
import { IMPORTANCE_LABEL, IMPORTANCE_OPTIONS } from '../ui/roleRules'
import { VOICE_MIN_SEC, VOICE_RECOMMEND_SEC, VOICE_TARGET_SEC, sampleValid } from './characterWall'
import type { CharacterLike } from './characterWall'
import type { AssetLike } from './assetsWall'
import { AssetImagePanel } from './AssetImagePanel'
import { PhaseSection } from './PhaseSection'

interface SegCast {
  no: number
  assetIds: string[]
}

function roleClass(importance: CharacterLike['importance']): string {
  return importance === 'lead' ? 'r-lead' : importance === 'support' ? 'r-support' : 'r-npc'
}

/**
 * 人物抽屉：原「角色库」抽屉能力（设定图 / 音色 / 重要度 / 外形 / 别名 / 段引用）
 * + 阶段树管理。角色库页与资产页共用这一份，避免两套。
 */
export function CharacterDrawer({
  projectPath,
  row,
  asset,
  projectAspect,
  onClose,
  onChanged
}: {
  projectPath: string
  row: CharacterLike
  asset: AssetLike | undefined
  /** 项目画幅：图片面板的比例下拉默认值 */
  projectAspect?: string | null
  onClose: () => void
  onChanged: () => void | Promise<void>
}): React.JSX.Element {
  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined
  const epScope = episodeId ? { episodeId } : {}

  const [aliasDraft, setAliasDraft] = useState(row.aliases.join('、'))
  const [appearanceDraft, setAppearanceDraft] = useState(row.appearance ?? '')
  const [voicePath, setVoicePath] = useState('')
  const [voiceDuration, setVoiceDuration] = useState(String(VOICE_TARGET_SEC))
  const [voicePanel, setVoicePanel] = useState(false)
  const [busy, setBusy] = useState(false)

  const [viewBusy, setViewBusy] = useState<'sheet' | null>(null)
  const [refPicker, setRefPicker] = useState(false)
  const [pickedRefs, setPickedRefs] = useState<string[]>([])
  const [localRefs, setLocalRefs] = useState<string[]>([])

  const [segCast, setSegCast] = useState<SegCast[] | null>(null)
  const [segLoading, setSegLoading] = useState(false)
  const segRequested = useRef(false)

  const images = asset?.images ?? []
  const phases = asset?.features?.phases ?? []
  const coverPhaseId = asset?.features?.coverPhaseId
  const openRefSegs = segCast && asset ? segCast.filter((s) => s.assetIds.includes(asset.id)).map((s) => s.no) : []

  /** 段引用要逐段查 manifest（156 段就是 156 次本地调用），只在打开抽屉后算一次。 */
  const ensureSegCast = async (): Promise<void> => {
    if (!projectPath || segRequested.current) return
    segRequested.current = true
    setSegLoading(true)
    const sb = await window.dc.storyboard.get({ projectPath, ...epScope })
    if (!sb.ok) {
      setSegCast([])
      setSegLoading(false)
      return
    }
    const nos = (sb.data.segments as { no: number }[]).map((s) => s.no)
    const manifests = await Promise.all(
      nos.map((no) => window.dc.asset.manifest({ projectPath, segmentNo: no, ...epScope }))
    )
    const out: SegCast[] = []
    manifests.forEach((m, i) => {
      const no = nos[i]
      if (!m.ok || no === undefined) return
      const refs = m.data.refs as unknown as { assetId: string }[]
      out.push({ no, assetIds: refs.map((r) => r.assetId) })
    })
    setSegCast(out)
    setSegLoading(false)
  }

  useEffect(() => {
    if (!row.isNarrator) void ensureSegCast()
    // 挂载即算一次；切换集时由外层重新挂载
  }, [])

  const bindImage = async (): Promise<void> => {
    setBusy(true)
    // 复用 asset.upsert：主进程弹选图框，图落到 资产/character/角色名-<sha8>.png
    const r = await window.dc.asset.upsert({ projectPath, kind: 'character', name: row.name })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已为「${row.name}」绑定人设图`)
      await onChanged()
    } else if (r.error.code === 'VALIDATION' && r.error.message.includes('未选择图片')) {
      toast.warn('已取消选图')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const generateSheet = async (): Promise<void> => {
    if (viewBusy) return
    setViewBusy('sheet')
    // 勾选的现有图 + 本地选的图都是「显式参考图」，服务端会与角色默认参考图合并去重
    const r = await window.dc.character.generateViews({
      projectPath,
      name: row.name,
      variant: 'sheet',
      references: [...pickedRefs, ...localRefs],
      ...(episodeId ? { episodeId } : {})
    })
    setViewBusy(null)
    if (r.ok) {
      toast.ok(`已生成「${row.name}」角色设定图（参考 ${r.data.references} 张），已挂到人设图`)
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const saveAppearance = async (): Promise<void> => {
    const r = await window.dc.character.upsert({ projectPath, name: row.name, appearance: appearanceDraft.trim() })
    if (r.ok) {
      toast.ok(`已保存「${row.name}」的外形提示词`)
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const saveAliases = async (): Promise<void> => {
    const aliases = aliasDraft
      .split(/[、,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    const r = await window.dc.character.upsert({ projectPath, name: row.name, aliases })
    if (r.ok) {
      toast.ok(`已保存「${row.name}」的别名`)
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const setImportance = async (importance: CharacterLike['importance']): Promise<void> => {
    const r = await window.dc.character.setImportance({ projectPath, name: row.name, importance })
    if (r.ok) {
      toast.ok(`${row.name} → ${IMPORTANCE_LABEL[importance]}`)
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const togglePickedRef = (path: string): void => {
    setPickedRefs((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]))
  }

  const pickLocalRefs = async (): Promise<void> => {
    const r = await window.dc.asset.pick({ multiple: true })
    if (r.ok) {
      if (r.data.length === 0) {
        toast.warn('已取消选图')
        return
      }
      setLocalRefs((prev) => Array.from(new Set([...prev, ...r.data])))
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const unbindRefs = async (): Promise<void> => {
    if (!asset || openRefSegs.length === 0) return
    const ok = await confirmDialog(
      '解绑参考图',
      `把「${row.name}」的参考图从 ${openRefSegs.length} 个段（第 ${openRefSegs.join('、')} 段）解绑？只解除段里的引用，人设图仍保留在「资产」页。`
    )
    if (!ok) return
    setBusy(true)
    let failed = 0
    for (const no of openRefSegs) {
      const current = segCast?.find((s) => s.no === no)
      const next = (current?.assetIds ?? []).filter((id) => id !== asset.id)
      const r = await window.dc.asset.bind({ projectPath, ...epScope, segmentNo: no, assetIds: next })
      if (!r.ok) failed++
    }
    setBusy(false)
    if (failed > 0) toast.error(`${failed} 个段解绑失败，刷新后重试`)
    else toast.ok(`已从 ${openRefSegs.length} 个段解绑「${row.name}」的参考图`)
    segRequested.current = false
    setSegCast(null)
    void ensureSegCast()
    await onChanged()
  }

  const uploadVoice = async (): Promise<void> => {
    if (!voicePath.trim()) {
      toast.warn('先填音频绝对路径')
      return
    }
    const sec = Number(voiceDuration)
    if (!sampleValid(sec)) {
      toast.warn(`音色不足 ${VOICE_MIN_SEC}s：${sec || 0}s 视为无效（建议 ${VOICE_RECOMMEND_SEC}s）`)
      return
    }
    setBusy(true)
    const r = await window.dc.voice.add({
      projectPath,
      character: row.name,
      sourcePath: voicePath.trim(),
      durationSec: sec,
      isLead: row.importance === 'lead'
    })
    setBusy(false)
    if (r.ok) {
      toast.ok(`已绑定 ${row.name} 的 ${sec}s 音色`)
      setVoicePanel(false)
      setVoicePath('')
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const removeVoice = async (sampleId: string): Promise<void> => {
    const r = await window.dc.voice.remove({ projectPath, id: sampleId })
    if (r.ok) {
      toast.ok('已解绑该音色样本')
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const setNarratorUseLead = async (useLead: boolean): Promise<void> => {
    const r = await window.dc.character.setNarrator({ projectPath, useLead })
    if (r.ok) {
      toast.ok(useLead ? '旁白改用主角音色' : '旁白使用自己的音色')
      await onChanged()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const pickVoiceFile = async (): Promise<void> => {
    const r = await window.dc.voice.pick({ multiple: false })
    if (r.ok) {
      if (r.data[0]) setVoicePath(r.data[0])
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  /** 音色面板：角色与旁白共用，旁白只多一个「删除」措辞 */
  const voiceSection = (): React.JSX.Element => (
    <div>
      <div className="section-title">音色样本（建议 {VOICE_RECOMMEND_SEC}s，≥{VOICE_MIN_SEC}s 有效）</div>
      {row.samples.length === 0 ? (
        row.isNarrator ? null : (
          <p className="inline-note">还没有音色样本。点底部「上传音色」，≥{VOICE_MIN_SEC}s 才有效。</p>
        )
      ) : (
        <div className="samples">
          {row.samples.map((s) => {
            const valid = sampleValid(s.durationSec)
            return (
              <div key={s.id} className={valid ? 'sample' : 'sample invalid'}>
                <span className="dot" style={{ background: valid ? 'var(--ok)' : 'var(--danger)' }} />
                <audio src={mediaUrl(s.path)} controls preload="none" />
                <span className="dur">{valid ? `${s.durationSec}s` : `${s.durationSec}s 无效`}</span>
                <Button type="button" variant="ghost" onClick={() => void removeVoice(s.id)}>
                  {row.isNarrator ? '删除' : '解绑'}
                </Button>
              </div>
            )
          })}
        </div>
      )}
      {voicePanel ? (
        <div className="row">
          <Input
            placeholder="音频绝对路径（wav/mp3，建议 10s）"
            value={voicePath}
            onChange={(e) => setVoicePath(e.target.value)}
            style={{ minWidth: 180 }}
          />
          <Button type="button" variant="ghost" onClick={() => void pickVoiceFile()}>
            选择
          </Button>
          <Input
            value={voiceDuration}
            onChange={(e) => setVoiceDuration(e.target.value)}
            style={{ width: 80, flex: 'none' }}
            aria-label="音色时长（秒）"
          />
          <Button
            type="button"
            onClick={() => void uploadVoice()}
            disabled={busy || !voicePath.trim() || !sampleValid(Number(voiceDuration))}
          >
            {row.isNarrator ? (row.samples.length ? '替换' : '上传') : '绑定'}
          </Button>
          {!sampleValid(Number(voiceDuration)) ? (
            <span className="inline-error">不足 {VOICE_MIN_SEC}s 无效</span>
          ) : null}
        </div>
      ) : null}
    </div>
  )

  return (
    <Drawer
      open
      wide
      title={row.name}
      badge={
        row.isNarrator ? null : (
          <span className={`role ${roleClass(row.importance)}`} style={{ position: 'static' }}>
            {IMPORTANCE_LABEL[row.importance]}
          </span>
        )
      }
      onClose={onClose}
      footer={
        row.isNarrator ? (
          <Button type="button" variant="primary" onClick={() => setVoicePanel((v) => !v)}>
            {voicePanel ? '收起上传' : row.samples.length ? '替换样本' : '上传样本'}
          </Button>
        ) : (
          <>
            <Button type="button" variant="primary" onClick={() => void bindImage()} disabled={busy}>
              绑定人设图
            </Button>
            <Button type="button" onClick={() => setVoicePanel((v) => !v)}>
              上传音色
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => void unbindRefs()}
              disabled={busy || !asset || openRefSegs.length === 0}
            >
              解绑段引用
            </Button>
          </>
        )
      }
    >
      {row.isNarrator ? (
        <>
          {voiceSection()}
          <div className="row row-tight">
            <label className="settings-switch">
              <input
                type="checkbox"
                checked={row.narratorUseLead === true}
                onChange={(e) => void setNarratorUseLead(e.target.checked)}
                aria-label="旁白使用主角音色"
              />
              <span className="settings-switch-track" aria-hidden="true">
                <span className="settings-switch-thumb" />
              </span>
              <span>旁白使用主角音色</span>
            </label>
          </div>
        </>
      ) : (
        <>
          {asset ? (
            <PhaseSection
              projectPath={projectPath}
              {...(episodeId ? { episodeId } : {})}
              assetId={asset.id}
              kind="character"
              name={row.name}
              phases={phases}
              images={images}
              {...(coverPhaseId ? { coverPhaseId } : {})}
              onChanged={onChanged}
            />
          ) : null}
          <p className="inline-note" style={{ marginTop: -6 }}>
            {segLoading ? '…' : `被 ${openRefSegs.length} 段引用`} · {images.length} 图
          </p>

          {asset ? (
            <AssetImagePanel
              projectPath={projectPath}
              asset={asset}
              prompt={appearanceDraft || row.appearance || ''}
              projectAspect={projectAspect ?? null}
              {...(episodeId ? { episodeId } : {})}
              hideGenerate
              onChanged={onChanged}
            />
          ) : null}

          <div>
            <div className="section-title">生成角色设定图（竖版 2:3，上特写 / 下三视图）</div>
            <div className="row row-tight">
              <Button
                type="button"
                variant="primary"
                onClick={() => void generateSheet()}
                disabled={viewBusy !== null}
                data-testid="character-sheet-generate"
              >
                {viewBusy === 'sheet' ? '生成设定图中…' : '生成角色设定图'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setRefPicker((v) => !v)}
                disabled={viewBusy !== null}
              >
                附加参考图（{pickedRefs.length + localRefs.length}）
              </Button>
            </div>
            {refPicker ? (
              <div className="ref-picker">
                {images.length > 0 ? (
                  <div className="ref-pick-grid">
                    {images.map((img) => (
                      <button
                        key={img.sha256 ?? img.path}
                        type="button"
                        className={pickedRefs.includes(img.path) ? 'ref-pick on' : 'ref-pick'}
                        onClick={() => togglePickedRef(img.path)}
                        title={img.path}
                      >
                        <img src={mediaUrl(img.path)} alt={`${row.name} 参考图`} loading="lazy" />
                      </button>
                    ))}
                  </div>
                ) : null}
                <div className="row row-tight">
                  <Button type="button" variant="ghost" onClick={() => void pickLocalRefs()}>
                    从本地选图
                  </Button>
                  {pickedRefs.length + localRefs.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setPickedRefs([])
                        setLocalRefs([])
                      }}
                    >
                      清空选择
                    </Button>
                  ) : null}
                </div>
                {localRefs.length ? (
                  <ul className="ref-pick-list">
                    {localRefs.map((file) => (
                      <li key={file}>
                        <span className="ellipsis" title={file}>
                          {baseName(file)}
                        </span>
                        <Button type="button" variant="ghost" onClick={() => setLocalRefs((prev) => prev.filter((p) => p !== file))}>
                          移除
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>

          {voiceSection()}

          <dl className="kv">
            <dt>重要度</dt>
            <dd>
              <Select
                value={row.importance}
                onChange={(e) => void setImportance(e.target.value as CharacterLike['importance'])}
                aria-label="重要度"
              >
                {IMPORTANCE_OPTIONS.map((k) => (
                  <option key={k} value={k}>
                    {IMPORTANCE_LABEL[k]}
                  </option>
                ))}
              </Select>
            </dd>
            <dt>出场</dt>
            <dd>
              {row.stats.segments} 段 / {row.stats.shots} 镜 / {row.stats.lines} 句
            </dd>
            <dt>外形提示词</dt>
            <dd>
              <textarea
                className="prompt-editor"
                rows={3}
                value={appearanceDraft}
                onChange={(e) => setAppearanceDraft(e.target.value)}
                placeholder="剧本抽取生成，可手动修改；生成角色设定图时优先使用这段外形"
                aria-label="外形提示词"
              />
              <div className="row row-tight">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => void saveAppearance()}
                  disabled={busy || appearanceDraft.trim() === (row.appearance ?? '')}
                >
                  保存外形提示词
                </Button>
              </div>
            </dd>
            <dt>别名</dt>
            <dd>
              <Input
                value={aliasDraft}
                onChange={(e) => setAliasDraft(e.target.value)}
                placeholder="用、或逗号分隔"
                style={{ minWidth: 140 }}
              />
              <div className="row row-tight">
                <Button type="button" variant="ghost" onClick={() => void saveAliases()}>
                  保存别名
                </Button>
              </div>
            </dd>
          </dl>
        </>
      )}
    </Drawer>
  )
}
