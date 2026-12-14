import { useEffect, useRef, useState } from 'react'
import type { Episode } from '@dc/contracts'
import { Input } from '../ui/primitives'
import { confirmDialog, toast } from '../ui/feedback'
import { useEpisode } from './EpisodeContext'
import {
  episodeNoLabel,
  episodeSwitchLabel,
  moveEpisodeIds,
  nextEpisodeNo
} from './episodeStore'

/**
 * 侧栏顶部的集切换器：显示「第 03 集 / 共 60 集」，下拉里切集 + 新建/重命名/删除/排序。
 * 只在项目打开后出现；切换集只改全局当前集，各页监听 currentEpisodeId 自行重载。
 */
export function EpisodeSwitcher(): React.JSX.Element | null {
  const scope = useEpisode()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const rootRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: MouseEvent): void => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false)
        setRenamingId(null)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (!scope.projectPath || scope.episodes.length === 0) return null

  const run = async (task: () => Promise<void>): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await task()
    } finally {
      setBusy(false)
    }
  }

  const createEpisode = (): void =>
    void run(async () => {
      const no = nextEpisodeNo(scope.episodes)
      const r = await window.dc.episode.create({ projectPath: scope.projectPath, title: `第 ${no} 集` })
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return
      }
      await scope.refresh()
      scope.setEpisode(r.data.id)
      setOpen(false)
      toast.ok(`已新建第 ${r.data.no} 集`)
    })

  const startRename = (episode: Episode): void => {
    setRenamingId(episode.id)
    setRenameDraft(episode.title)
  }

  const commitRename = (episode: Episode): void =>
    void run(async () => {
      const title = renameDraft.trim()
      if (!title) {
        toast.warn('集标题不能为空')
        return
      }
      if (title === episode.title) {
        setRenamingId(null)
        return
      }
      const r = await window.dc.episode.rename({ projectPath: scope.projectPath, id: episode.id, title })
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return
      }
      setRenamingId(null)
      await scope.refresh()
    })

  const removeEpisode = (episode: Episode): void =>
    void run(async () => {
      const ok = await confirmDialog(
        '删除集',
        `删除「${episode.title}」及其剧本、分镜、生成与审批记录？此操作不可撤销。`
      )
      if (!ok) return
      const r = await window.dc.episode.remove({ projectPath: scope.projectPath, id: episode.id })
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return
      }
      await scope.refresh()
      toast.ok(`已删除「${episode.title}」`)
    })

  const moveEpisode = (index: number, delta: -1 | 1): void =>
    void run(async () => {
      const next = moveEpisodeIds(
        scope.episodes.map((e) => e.id),
        index,
        delta
      )
      if (!next) return
      const r = await window.dc.episode.reorder({ projectPath: scope.projectPath, ids: next })
      if (!r.ok) {
        toast.error(`${r.error.code}: ${r.error.message}`)
        return
      }
      await scope.refresh()
    })

  const label = episodeSwitchLabel(scope.currentEpisode, scope.episodes.length)

  return (
    <div className="episode-switch" ref={rootRef}>
      <button
        type="button"
        className="episode-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title="切换集"
      >
        <span className="num">{label || '分集'}</span>
        <span className="episode-caret">{open ? '▴' : '▾'}</span>
      </button>
      {open ? (
        <div className="episode-menu" role="menu">
          <div className="episode-menu-head">
            <span className="num">共 {scope.episodes.length} 集</span>
            <button type="button" className="link" disabled={busy} onClick={createEpisode}>
              新建集
            </button>
          </div>
          <div className="episode-list">
            {scope.episodes.map((episode, index) => {
              const active = episode.id === scope.currentEpisodeId
              const renamed = renamingId === episode.id
              return (
                <div key={episode.id} className={active ? 'episode-row active' : 'episode-row'}>
                  {renamed ? (
                    <Input
                      className="episode-rename"
                      autoFocus
                      value={renameDraft}
                      disabled={busy}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename(episode)
                        if (e.key === 'Escape') setRenamingId(null)
                      }}
                      aria-label={`重命名第 ${episode.no} 集`}
                    />
                  ) : (
                    <button
                      type="button"
                      className="episode-item"
                      role="menuitem"
                      onClick={() => {
                        scope.setEpisode(episode.id)
                        setOpen(false)
                      }}
                    >
                      <span className="episode-no num">{episodeNoLabel(episode.no)}</span>
                      <span className="episode-title">{episode.title}</span>
                    </button>
                  )}
                  <div className="episode-actions">
                    {renamed ? (
                      <>
                        <button
                          type="button"
                          className="episode-act"
                          title="保存标题"
                          disabled={busy}
                          onClick={() => commitRename(episode)}
                        >
                          ✓
                        </button>
                        <button
                          type="button"
                          className="episode-act"
                          title="取消"
                          disabled={busy}
                          onClick={() => setRenamingId(null)}
                        >
                          ×
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="episode-act"
                          title="上移"
                          disabled={busy || index === 0}
                          onClick={() => moveEpisode(index, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="episode-act"
                          title="下移"
                          disabled={busy || index === scope.episodes.length - 1}
                          onClick={() => moveEpisode(index, 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="episode-act"
                          title="重命名"
                          disabled={busy}
                          onClick={() => startRename(episode)}
                        >
                          ✎
                        </button>
                        <button
                          type="button"
                          className="episode-act"
                          title="删除本集"
                          disabled={busy}
                          onClick={() => removeEpisode(episode)}
                        >
                          ✕
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      ) : null}
    </div>
  )
}
