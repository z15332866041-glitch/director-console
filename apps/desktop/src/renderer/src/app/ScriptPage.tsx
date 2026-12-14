import { useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_EPISODE_DURATION_PRESET,
  EPISODE_DURATION_PRESET_LABELS,
  EPISODE_DURATION_PRESET_SPECS,
  SCRIPT_PACE_MODE_LABELS,
  episodeDurationPresetOrDefault
} from '@dc/contracts'
import type {
  EpisodeDurationPreset,
  Project,
  ScriptExtraction,
  ScriptPaceMode,
  ScriptStructured,
  StoryStyle
} from '@dc/contracts'
import { Button, Input, Select } from '../ui/primitives'
import { EmptyState } from '../ui/states'
import { toast } from '../ui/feedback'
import { StyleBadge, StyleDialog } from './StyleDialog'
import { Stat } from '../ui/visual'
import {
  characterColor,
  characterInitial,
  dialogueKindLabel,
  highlightText,
  nameIndex
} from './scriptHighlight'
import { useEpisode } from './EpisodeContext'
import { EpisodeImportDialog } from './EpisodeImportDialog'
import { toEpisodeImportPayload } from './episodeStore'
import type { ImportRowDraft } from './episodeStore'

type Draft = ScriptExtraction

/** 导入/演示剧本返回的公共形状（多集文本先预览确认）。 */
interface ImportResultLike {
  structured: ScriptStructured
  encoding: string
  episodes: { no: number; title: string; chars: number; text: string }[]
  needsConfirm: boolean
}

interface SceneLike {
  index: number
  title: string
  text: string
}

const META_LINE = /^(标题|集数|时长|场景|人物|音效|时间|地点|道具|备注)[：:]/
const DIALOGUE_LINE =
  /^(?:[（(][^）)]{1,12}[）)]\s*)?[\u4e00-\u9fa5A-Za-z0-9_·]{1,12}(?:\s*[（(][^）)]{1,12}[）)])?\s*[：:]\s*\S/

/** 按「名字：台词」数一遍，跳过场景/人物/音效等元信息行 */
function countDialogueLines(structured: ScriptStructured): number {
  let n = 0
  for (const scene of structured.scenes) {
    for (const line of scene.text.split(/\r?\n/)) {
      const t = line.trim()
      if (!t || META_LINE.test(t)) continue
      if (DIALOGUE_LINE.test(t)) n += 1
    }
  }
  return n
}

export function ScriptPage({ project }: { project: Project | null }): React.JSX.Element {
  const [data, setData] = useState<ScriptStructured | null>(null)
  const [encoding, setEncoding] = useState<string>('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [busy, setBusy] = useState(false)
  const [extracting, setExtracting] = useState(false)
  const [splitting, setSplitting] = useState(false)
  const [paceMode, setPaceMode] = useState<ScriptPaceMode>('drama')
  const [durationPreset, setDurationPreset] = useState<EpisodeDurationPreset>(DEFAULT_EPISODE_DURATION_PRESET)
  const [style, setStyle] = useState<StoryStyle | null>(null)
  const [styleOpen, setStyleOpen] = useState(false)
  const [extractError, setExtractError] = useState<string | null>(null)
  const [transcript, setTranscript] = useState('')
  const [mediaPath, setMediaPath] = useState('')
  const [focus, setFocus] = useState<number | null>(null)
  const [segmentCount, setSegmentCount] = useState<number | null>(null)
  const [recon, setRecon] = useState<{
    coverage: number
    missing: { speaker: string; text: string }[]
    mismatched: { speaker: string; text: string; candidate: string }[]
  } | null>(null)
  const [importRows, setImportRows] = useState<ImportRowDraft[]>([])
  const [importNotes, setImportNotes] = useState<string[]>([])
  const [importOpen, setImportOpen] = useState(false)
  const [importBusy, setImportBusy] = useState(false)

  const scope = useEpisode()
  const episodeId = scope.currentEpisodeId ?? undefined

  const projectPath = project?.path ?? ''
  const extraction = draft ?? data?.extraction ?? null
  const scenes = useMemo<SceneLike[]>(() => {
    if (!data) return []
    if (data.scenes.length > 0) {
      return data.scenes.map((s) => ({ index: s.index, title: s.title, text: s.text }))
    }
    return [{ index: 0, title: '全文', text: data.raw }]
  }, [data])
  const names = useMemo(() => nameIndex(extraction?.characters ?? []), [extraction])
  const nameColor = (speaker: string): string => {
    const hit = names.find((n) => n.label === speaker.trim())
    return hit ? characterColor(hit.index) : 'var(--muted)'
  }
  const aliasCount = (extraction?.characters ?? []).reduce((a, c) => a + c.aliases.length, 0)
  const dialogueKinds = useMemo(() => {
    const out = { dialogue: 0, vo: 0, inner: 0, action: 0 }
    for (const l of extraction?.dialogue ?? []) out[l.kind] += 1
    return out
  }, [extraction])

  const reqIdRef = useRef(0)

  const load = async (): Promise<void> => {
    if (!projectPath) return
    const reqId = ++reqIdRef.current
    const ep = episodeId ? { episodeId } : {}
    const [r, sb, st] = await Promise.all([
      window.dc.script.get({ projectPath, ...ep }),
      window.dc.storyboard.get({ projectPath, ...ep }),
      window.dc.storySetting.styleGet({ projectPath })
    ])
    if (reqId !== reqIdRef.current) return
    if (r.ok && r.data) {
      const doc = r.data as { structured: ScriptStructured | null }
      setData(doc.structured)
      setDraft(doc.structured?.extraction ?? null)
      if (doc.structured?.extraction?.paceMode) setPaceMode(doc.structured.extraction.paceMode)
      if (doc.structured?.extraction?.durationPreset) {
        setDurationPreset(episodeDurationPresetOrDefault(doc.structured.extraction.durationPreset))
      }
    } else if (r.ok) {
      // 切到空集：清掉上一集的剧本，避免串集显示
      setData(null)
      setDraft(null)
    }
    if (st.ok) setStyle(st.data)
    setSegmentCount(sb.ok ? (sb.data.segments as unknown[]).length : null)
  }

  useEffect(() => {
    void load()
    return () => {
      reqIdRef.current++
    }
  }, [projectPath, episodeId])

  // 多集文本只进预览弹窗，确认前不写库；单集导入直接落到当前集
  const applyImportResult = (result: ImportResultLike, doneText: string): boolean => {
    setEncoding(result.encoding)
    if (result.needsConfirm && result.episodes.length > 0) {
      setImportRows(
        result.episodes.map((e) => ({ no: e.no, title: e.title, chars: e.chars, text: e.text }))
      )
      setImportNotes([])
      setImportOpen(true)
      return true
    }
    setData(result.structured)
    setDraft(result.structured.extraction ?? null)
    setFocus(null)
    toast.ok(doneText)
    void scope.refresh()
    return false
  }

  const importScript = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.script.import({ projectPath: project.path, ...(episodeId ? { episodeId } : {}) })
    setBusy(false)
    if (r.ok) {
      applyImportResult(
        r.data,
        `已导入：${r.data.structured.stats.scenes} 场 / ${r.data.structured.stats.chars} 字（${r.data.encoding}）`
      )
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const confirmImport = async (rows: ImportRowDraft[]): Promise<void> => {
    if (!project) return
    const payload = toEpisodeImportPayload(rows)
    if (payload.length === 0) {
      toast.warn('至少保留一集')
      return
    }
    setImportBusy(true)
    const r = await window.dc.script.importEpisodesConfirm({ projectPath: project.path, episodes: payload })
    setImportBusy(false)
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return
    }
    setImportOpen(false)
    setImportRows([])
    setImportNotes([])
    const list = await scope.refresh()
    const first = list.find((e) => e.no === 1) ?? list[0]
    if (first && first.id !== scope.currentEpisodeId) scope.setEpisode(first.id)
    else await load()
    toast.ok(`已导入 ${r.data.episodes.length} 集`)
  }

  const autoSplit = async (): Promise<void> => {
    if (!project || !data) return
    setBusy(true)
    setSplitting(true)
    setExtractError(null)
    const r = await window.dc.script.autoSplit({
      projectPath: project.path,
      durationPreset,
      ...(episodeId ? { episodeId } : {})
    })
    setBusy(false)
    setSplitting(false)
    if (!r.ok) {
      const msg = `${r.error.code}: ${r.error.message}`
      setExtractError(msg)
      toast.error(msg)
      return
    }
    setImportRows(
      r.data.episodes.map((ep) => ({
        no: ep.no,
        title: ep.title,
        chars: ep.chars,
        text: ep.text,
        summary: ep.summary,
        hook: ep.hook
      }))
    )
    setImportNotes(r.data.notes ?? [])
    setImportOpen(true)
    toast.ok(`AI 精炼分集完成：共 ${r.data.episodes.length} 集，确认后落库`)
  }

  const seedDemo = async (): Promise<void> => {
    if (!project) return
    setBusy(true)
    const r = await window.dc.script.seedDemo({ projectPath: project.path, ...(episodeId ? { episodeId } : {}) })
    setBusy(false)
    if (r.ok) {
      setFocus(null)
      const pending = applyImportResult(
        r.data,
        `已载入测试剧本：${r.data.structured.stats.scenes} 场 / ${countDialogueLines(r.data.structured)} 句台词`
      )
      if (!pending) await load()
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const extract = async (): Promise<void> => {
    if (!project) return
    if (!style) {
      toast.warn('先确认全剧风格，再抽取')
      setStyleOpen(true)
      return
    }
    setBusy(true)
    setExtracting(true)
    setExtractError(null)
    const r = await window.dc.script.extract({
      projectPath: project.path,
      paceMode,
      ...(paceMode === 'drama' ? { durationPreset } : {}),
      ...(episodeId ? { episodeId } : {})
    })
    setBusy(false)
    setExtracting(false)
    if (r.ok) {
      setDraft(r.data)
      setChecked({})
      setFocus(null)
      const durLabel =
        (r.data.paceMode ?? paceMode) === 'drama'
          ? ` / ${EPISODE_DURATION_PRESET_LABELS[episodeDurationPresetOrDefault(r.data.durationPreset ?? durationPreset)]}`
          : ''
      toast.ok(
        `抽取完成（${SCRIPT_PACE_MODE_LABELS[r.data.paceMode ?? paceMode]}${durLabel}）：角色 ${r.data.characters.length} / 场景 ${r.data.scenes.length} / 道具 ${(r.data.props ?? []).length} / 台词 ${r.data.dialogue.length}`
      )
    } else {
      const msg = `${r.error.code}: ${r.error.message}`
      setExtractError(msg)
      toast.error(msg)
    }
  }

  const save = async (): Promise<void> => {
    if (!project || !draft) return
    setBusy(true)
    const r = await window.dc.script.saveExtraction({
      projectPath: project.path,
      ...(episodeId ? { episodeId } : {}),
      extraction: draft
    })
    setBusy(false)
    if (r.ok) toast.ok('已保存到 剧本/结构化.json')
    else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const transcribe = async (): Promise<void> => {
    if (!project) return
    if (!mediaPath.trim()) {
      toast.warn('先填音频/视频路径')
      return
    }
    setBusy(true)
    const r = await window.dc.script.transcribe({ projectPath: project.path, mediaPath: mediaPath.trim() })
    setBusy(false)
    if (r.ok) {
      setTranscript(r.data.text)
      toast.ok('转写完成，可直接对账')
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const reconcile = async (): Promise<void> => {
    if (!project) return
    if (!transcript.trim()) {
      toast.warn('先粘贴 ASR 转写文本')
      return
    }
    setBusy(true)
    const r = await window.dc.script.reconcile({ projectPath: project.path, transcript })
    setBusy(false)
    if (r.ok) {
      setRecon(r.data)
      toast.ok(`对账完成：覆盖 ${(r.data.coverage * 100).toFixed(0)}%`)
    } else toast.error(`${r.error.code}: ${r.error.message}`)
  }

  const skip = (): void => {
    toast.info('已跳过校验（不影响后续；接入分镜时会再提示）')
    window.location.hash = '#/storyboard'
  }

  if (!project) {
    return (
      <section className="panel">
        <h2>剧本</h2>
        <EmptyState title="尚未打开项目" hint="先到「项目」页新建或打开一个项目。" />
      </section>
    )
  }

  const patch = (fn: (d: Draft) => void): void => {
    if (!draft) return
    const next = structuredClone(draft)
    fn(next)
    setDraft(next)
  }

  const saveStyle = async (next: StoryStyle): Promise<boolean> => {
    if (!project) return false
    const r = await window.dc.storySetting.styleSet({ projectPath: project.path, style: next })
    if (!r.ok) {
      toast.error(`${r.error.code}: ${r.error.message}`)
      return false
    }
    setStyle(r.data)
    toast.ok(`全剧风格：${r.data.name}`)
    return true
  }

  return (
    <section className="panel">
      <div className="page-head">
        <div>
          <h2>剧本</h2>
          <div className="script-meta-bar">
            <span className="script-meta-pill">{project.name}</span>
            {encoding ? <span className="script-meta-pill">编码 {encoding}</span> : null}
            {draft?.docType ? <span className="script-meta-pill">文档类型 {draft.docType}</span> : null}
            {draft?.paceMode ? (
              <span className="script-meta-pill">{SCRIPT_PACE_MODE_LABELS[draft.paceMode]}</span>
            ) : null}
            {(draft?.paceMode ?? paceMode) === 'drama' && draft?.durationPreset ? (
              <span className="script-meta-pill">
                {EPISODE_DURATION_PRESET_LABELS[episodeDurationPresetOrDefault(draft.durationPreset)]}
              </span>
            ) : null}
            <StyleBadge style={style} onOpen={() => setStyleOpen(true)} />
            <span title="编码自动识别；扫描件提示先 OCR">支持 txt / md / docx / pdf</span>
          </div>
        </div>
        <div className="vis-actions">
          <Button
            type="button"
            variant={!data ? 'primary' : 'default'}
            onClick={() => void importScript()}
            disabled={busy}
          >
            {busy ? '处理中…' : '导入剧本'}
          </Button>
          <Button type="button" variant="ghost" onClick={() => void seedDemo()} disabled={busy}>
            载入内置测试剧本
          </Button>
          <div className="toolbar-group">
            <Select
              aria-label="拆解节奏模式"
              value={paceMode}
              disabled={busy}
              onChange={(e) => setPaceMode(e.target.value as ScriptPaceMode)}
            >
              <option value="drama">短剧模式</option>
              <option value="infoflow">信息流模式（快节奏）</option>
            </Select>
            {paceMode === 'drama' ? (
              <Select
                aria-label="单集目标时长"
                value={durationPreset}
                disabled={busy}
                onChange={(e) => setDurationPreset(e.target.value as EpisodeDurationPreset)}
              >
                <option value="60s">60秒一集</option>
                <option value="120_180s">2–3分钟一集</option>
                <option value="unlimited">不限时长</option>
              </Select>
            ) : null}
            {paceMode === 'drama' && data ? (
              <Button
                type="button"
                variant="ghost"
                onClick={() => void autoSplit()}
                disabled={busy}
                title="一边去水精炼（只留核心内心戏与主线冲突），一边按钩子拆分成多集"
              >
                {splitting ? '分集精炼中…' : 'AI 精炼分集'}
              </Button>
            ) : null}
            <Button
              type="button"
              variant={data ? 'primary' : 'default'}
              onClick={() => void extract()}
              disabled={busy || !data}
            >
              {extracting ? '抽取中…（最长 10 分钟）' : '结构化抽取'}
            </Button>
          </div>
          <Button type="button" variant="ghost" onClick={() => void save()} disabled={busy || !draft}>
            保存修改
          </Button>
        </div>
      </div>

      {extractError ? (
        <div className="callout callout-warn" role="alert" style={{ marginTop: 10 }}>
          抽取失败：{extractError}
          <span className="muted">（检查 设置 → 网络代理，或模型 Key）</span>
        </div>
      ) : null}

      {!data ? (
        <EmptyState
          title="还没有剧本"
          hint="导入 txt / md / docx / pdf，系统会识别编码、切分场景并落库。"
          action={
            <Button type="button" onClick={() => void seedDemo()} disabled={busy}>
              载入内置测试剧本
            </Button>
          }
        />
      ) : (
        <>
          <div className="vis-stats">
            <Stat
              label="段数"
              value={segmentCount === null ? '—' : segmentCount}
              hint={segmentCount === null ? '分镜数据不可用' : segmentCount === 0 ? '尚未生成分镜' : '分镜段（15s 容器）'}
            />
            <Stat
              label="角色数"
              value={extraction?.characters.length ?? 0}
              hint={extraction ? `别名 ${aliasCount} 个` : '还没有抽取结果'}
            />
            <Stat
              label="台词条数"
              value={extraction?.dialogue.length ?? 0}
              hint={extraction ? `对白 ${dialogueKinds.dialogue} · 旁白 ${dialogueKinds.vo} · 心声 ${dialogueKinds.inner} · 动作 ${dialogueKinds.action}` : '还没有抽取结果'}
            />
          </div>

          {paceMode === 'drama' &&
          EPISODE_DURATION_PRESET_SPECS[durationPreset].suggestSplitChars !== null &&
          data.stats.chars > (EPISODE_DURATION_PRESET_SPECS[durationPreset].suggestSplitChars ?? Infinity) ? (
            <div className="callout callout-info" style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 12, justifyContent: 'space-between' }}>
              <span>
                当前剧本共 <strong className="num">{data.stats.chars}</strong> 字，按「
                {EPISODE_DURATION_PRESET_LABELS[durationPreset]}」单集可能放不下。建议先点右侧「AI 精炼分集」：一边去水砍废戏、只留核心内心戏，一边按强冲突钩子拆成多集，避免后续视频生成浪费算力。
              </span>
              <Button type="button" variant="primary" onClick={() => void autoSplit()} disabled={busy}>
                {splitting ? '分集精炼中…' : '一键 AI 精炼分集'}
              </Button>
            </div>
          ) : null}

          <div className="vis-split">
            <article className="vis-orig">
              <div className="vis-orig-head">
                <strong style={{ color: 'var(--text)' }}>原文</strong>
                <span>
                  {data.stats.scenes} 场 · {data.stats.chars} 字
                </span>
                <span className="spacer" />
                <span>{extraction ? '点右侧角色聚焦高亮' : '抽取后角色名同色高亮'}</span>
              </div>
              <div className="vis-orig-body">
                {scenes.map((s) => (
                  <section key={`${s.index}-${s.title}`}>
                    <div className="vis-scene-title">{s.title || `第 ${s.index} 场`}</div>
                    <p>
                      {highlightText(s.text, names).map((p, i) =>
                        p.index === null || (focus !== null && p.index !== focus) ? (
                          <span key={i}>{p.text}</span>
                        ) : (
                          <mark
                            key={i}
                            className={focus === p.index ? 'vis-hl focus' : 'vis-hl'}
                            style={{
                              color: characterColor(p.index),
                              background: `color-mix(in srgb, ${characterColor(p.index)} 16%, transparent)`
                            }}
                            title={names.find((n) => n.index === p.index)?.label ?? ''}
                          >
                            {p.text}
                          </mark>
                        )
                      )}
                    </p>
                  </section>
                ))}
              </div>
            </article>

            <div className="vis-extract">
              {!extraction ? (
                <section className="vis-panel">
                  <EmptyState title="还没有抽取结果" hint="点右上角「结构化抽取」，这里会按角色 / 场景 / 台词分类展示。" />
                </section>
              ) : (
                <>
                  <section className="vis-panel">
                    <h3>
                      角色 <span>{extraction.characters.length}</span>
                      {focus !== null ? (
                        <button type="button" className="btn btn-ghost" style={{ marginLeft: 'auto', padding: '0 6px' }} onClick={() => setFocus(null)}>
                          清除聚焦
                        </button>
                      ) : null}
                    </h3>
                    {extraction.characters.length === 0 ? (
                      <p className="vis-empty">没有识别到角色，可在下面「编辑抽取结果」里手动补。</p>
                    ) : (
                      <div className="vis-charcards">
                        {extraction.characters.map((c, i) => (
                          <button
                            key={`${c.name}-${i}`}
                            type="button"
                            className={focus === i ? 'vis-charcard on' : 'vis-charcard'}
                            onClick={() => setFocus(focus === i ? null : i)}
                            title={[c.name, ...c.aliases].filter(Boolean).join(' / ')}
                          >
                            <span className="av" style={{ background: characterColor(i) }}>
                              {characterInitial(c.name)}
                            </span>
                            <span className="nm" style={{ color: characterColor(i) }}>
                              {c.name}
                            </span>
                            {c.aliases.length ? <span className="al">{c.aliases.join('、')}</span> : null}
                          </button>
                        ))}
                      </div>
                    )}
                    <p className="vis-note">同一角色在原文与台词里同色；点角色可只看它的出现位置。</p>
                  </section>

                  <section className="vis-panel">
                    <h3>
                      场景 <span>{extraction.scenes.length}</span>
                    </h3>
                    {extraction.scenes.length === 0 ? (
                      <p className="vis-empty">没有识别到场景。</p>
                    ) : (
                      <div className="vis-tags">
                        {extraction.scenes.map((s, i) => (
                          <span key={`${s.name}-${i}`} className="vis-scene-tag">
                            <strong>{s.name}</strong>
                            {s.era ? <span className="m">{s.era}</span> : null}
                            {s.light ? <span className="m">{s.light}</span> : null}
                            {s.mood ? <span className="m">{s.mood}</span> : null}
                          </span>
                        ))}
                      </div>
                    )}
                  </section>

                  <section className="vis-panel">
                    <h3>
                      台词 <span>{extraction.dialogue.length}</span>
                    </h3>
                    {extraction.dialogue.length === 0 ? (
                      <p className="vis-empty">没有识别到台词。</p>
                    ) : (
                      <div className="vis-lines">
                        {extraction.dialogue.map((l) => (
                          <div key={l.id} className="vis-line">
                            <span className="sp" style={{ color: nameColor(l.speaker) }}>
                              {l.speaker}
                            </span>
                            <span className="tx">{l.text || <span className="muted">（空）</span>}</span>
                            <span className="kd">{dialogueKindLabel(l.kind)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>

          <details className="vis-edit details-panel">
            <summary>
              <span>编辑抽取结果（角色 / 场景 / 台词 / 建议校验 / 台词对账）</span>
              {draft ? (
                <span className="details-count">
                  {draft.characters.length} 角色 · {draft.scenes.length} 场景 · {draft.dialogue.length} 台词
                </span>
              ) : null}
            </summary>

            {draft ? (
              <>
                <div className="panel-inner">
                  <h3>角色（{draft.characters.length}）</h3>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>姓名</th>
                        <th>别名（逗号分隔）</th>
                        <th>外形</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {draft.characters.map((c, i) => (
                        <tr key={i}>
                          <td>
                            <Input
                              value={c.name}
                              onChange={(e) =>
                                patch((d) => {
                                  d.characters[i]!.name = e.target.value
                                })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              value={c.aliases.join(',')}
                              onChange={(e) =>
                                patch((d) => {
                                  d.characters[i]!.aliases = e.target.value
                                    .split(',')
                                    .map((s) => s.trim())
                                    .filter(Boolean)
                                })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              value={c.appearance ?? ''}
                              onChange={(e) =>
                                patch((d) => {
                                  d.characters[i]!.appearance = e.target.value
                                })
                              }
                            />
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() =>
                                patch((d) => {
                                  d.characters.splice(i, 1)
                                })
                              }
                            >
                              删
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      patch((d) => {
                        d.characters.push({ name: '新角色', aliases: [] })
                      })
                    }
                  >
                    + 角色
                  </Button>
                </div>

                <div className="panel-inner">
                  <h3>场景（{draft.scenes.length}）</h3>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>名称</th>
                        <th>年代</th>
                        <th>光线</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {draft.scenes.map((s, i) => (
                        <tr key={i}>
                          <td>
                            <Input
                              value={s.name}
                              onChange={(e) =>
                                patch((d) => {
                                  d.scenes[i]!.name = e.target.value
                                })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              value={s.era ?? ''}
                              onChange={(e) =>
                                patch((d) => {
                                  d.scenes[i]!.era = e.target.value
                                })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              value={s.light ?? ''}
                              onChange={(e) =>
                                patch((d) => {
                                  d.scenes[i]!.light = e.target.value
                                })
                              }
                            />
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() =>
                                patch((d) => {
                                  d.scenes.splice(i, 1)
                                })
                              }
                            >
                              删
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      patch((d) => {
                        d.scenes.push({ name: '新场景' })
                      })
                    }
                  >
                    + 场景
                  </Button>
                </div>

                <div className="panel-inner">
                  <h3>台词（{draft.dialogue.length}）</h3>
                  <table className="table">
                    <thead>
                      <tr>
                        <th>场</th>
                        <th>说话人</th>
                        <th>台词</th>
                        <th>类型</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {draft.dialogue.map((l, i) => (
                        <tr key={l.id}>
                          <td style={{ width: 70 }}>
                            <Input
                              type="number"
                              value={l.sceneIndex}
                              onChange={(e) =>
                                patch((d) => {
                                  d.dialogue[i]!.sceneIndex = Number(e.target.value)
                                })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              value={l.speaker}
                              onChange={(e) =>
                                patch((d) => {
                                  d.dialogue[i]!.speaker = e.target.value
                                })
                              }
                            />
                          </td>
                          <td>
                            <Input
                              value={l.text}
                              onChange={(e) =>
                                patch((d) => {
                                  d.dialogue[i]!.text = e.target.value
                                })
                              }
                            />
                          </td>
                          <td>
                            <Select
                              value={l.kind}
                              onChange={(e) =>
                                patch((d) => {
                                  d.dialogue[i]!.kind = e.target.value as 'dialogue' | 'vo' | 'inner' | 'action'
                                })
                              }
                            >
                              <option value="dialogue">对白</option>
                              <option value="vo">旁白</option>
                              <option value="inner">心声</option>
                              <option value="action">动作</option>
                            </Select>
                          </td>
                          <td>
                            <Button
                              type="button"
                              variant="ghost"
                              onClick={() =>
                                patch((d) => {
                                  d.dialogue.splice(i, 1)
                                })
                              }
                            >
                              删
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      patch((d) => {
                        d.dialogue.push({
                          id: `manual-${d.dialogue.length + 1}`,
                          sceneIndex: 1,
                          speaker: '未知',
                          text: '',
                          kind: 'dialogue'
                        })
                      })
                    }
                  >
                    + 台词
                  </Button>
                </div>

                <div className="panel-inner">
                  <h3>建议校验（可跳过，不阻塞）</h3>
                  <ul className="check-list">
                    {draft.suggestions.map((sug) => (
                      <li key={sug}>
                        <label>
                          <input
                            type="checkbox"
                            checked={checked[sug] ?? false}
                            onChange={(e) => setChecked({ ...checked, [sug]: e.target.checked })}
                          />
                          {sug}
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="panel-inner">
                  <h3>台词对账（粘贴 ASR 转写，每行一句）</h3>
                  <textarea
                    className="prompt-editor"
                    rows={5}
                    value={transcript}
                    onChange={(e) => setTranscript(e.target.value)}
                    placeholder="走\n等一下"
                  />
                  <div className="row">
                    <Input
                      placeholder="音频/视频绝对路径（用本机 ASR 转写）"
                      value={mediaPath}
                      onChange={(e) => setMediaPath(e.target.value)}
                      style={{ minWidth: 320 }}
                    />
                    <Button type="button" variant="ghost" onClick={() => void transcribe()} disabled={busy || !mediaPath.trim()}>
                      ASR 转写
                    </Button>
                    <Button type="button" onClick={() => void reconcile()} disabled={busy}>
                      对账
                    </Button>
                  </div>
                  {recon ? (
                    <div>
                      <p className="muted">覆盖 {Math.round(recon.coverage * 100)}%</p>
                      {recon.missing.length ? (
                        <p className="issue-warn">
                          缺 {recon.missing.length} 条：{recon.missing.map((m) => m.text).slice(0, 5).join('、')}
                        </p>
                      ) : null}
                      {recon.mismatched.length ? (
                        <p className="issue-warn">
                          疑 {recon.mismatched.length} 条：
                          {recon.mismatched.map((m) => `${m.text}≈${m.candidate}`).slice(0, 3).join('；')}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="row" style={{ marginTop: 12 }}>
                  <Button type="button" onClick={() => void save()} disabled={busy}>
                    保存修改
                  </Button>
                  <Button type="button" variant="ghost" onClick={skip}>
                    跳过校验，继续
                  </Button>
                </div>
              </>
            ) : (
              <p className="vis-empty">还没有抽取结果；先点右上角「结构化抽取」。</p>
            )}
          </details>
        </>
      )}

      <StyleDialog
        open={styleOpen}
        style={style}
        onClose={() => setStyleOpen(false)}
        onSave={saveStyle}
      />

      <EpisodeImportDialog
        open={importOpen}
        initialRows={importRows}
        notes={importNotes}
        busy={importBusy}
        onCancel={() => {
          setImportOpen(false)
          setImportRows([])
          setImportNotes([])
        }}
        onConfirm={(rows) => void confirmImport(rows)}
      />
    </section>
  )
}
