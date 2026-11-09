import { useEffect, useMemo, useState } from 'react'
import { Input } from '../ui/primitives'

/** 收藏存本地（用户偏好，不属于项目） */
const FAV_KEY = 'dc-style-favorites'

export function readFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAV_KEY)
    const list = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function toggleFavorite(id: string): string[] {
  const next = readFavorites().includes(id) ? readFavorites().filter((x) => x !== id) : [...readFavorites(), id]
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify(next))
  } catch {
    /* 存储不可用时只在内存里生效 */
  }
  return next
}

export interface StylePickerItem {
  id: string
  label: string
  category: 'live' | '2d' | '3d'
  prompt: string
}

export function filterStyles(
  items: StylePickerItem[],
  tab: 'live' | '2d' | '3d' | 'fav',
  query: string,
  favorites: string[]
): StylePickerItem[] {
  const q = query.trim().toLowerCase()
  return items.filter((item) => {
    if (tab === 'fav' ? !favorites.includes(item.id) : item.category !== tab) return false
    return q ? item.label.toLowerCase().includes(q) : true
  })
}

export function StylePicker({
  presets,
  activeId,
  onPick,
  categories
}: {
  presets: readonly StylePickerItem[]
  activeId: string
  onPick: (preset: StylePickerItem) => void
  categories: readonly { id: 'live' | '2d' | '3d'; label: string }[]
}): React.JSX.Element {
  const [tab, setTab] = useState<'live' | '2d' | '3d' | 'fav'>('live')
  const [query, setQuery] = useState('')
  const [favorites, setFavorites] = useState<string[]>(() => readFavorites())

  useEffect(() => {
    setFavorites(readFavorites())
  }, [])

  const shown = useMemo(() => filterStyles([...presets], tab, query, favorites), [presets, tab, query, favorites])

  return (
    <div className="style-picker">
      <div className="style-picker-head">
        <div className="style-tabs" role="tablist">
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={tab === c.id}
              className={tab === c.id ? 'style-tab on' : 'style-tab'}
              onClick={() => setTab(c.id)}
            >
              {c.label}
            </button>
          ))}
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'fav'}
            className={tab === 'fav' ? 'style-tab on' : 'style-tab'}
            onClick={() => setTab('fav')}
          >
            收藏 {favorites.length ? favorites.length : ''}
          </button>
        </div>
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索风格"
          aria-label="搜索风格"
          style={{ maxWidth: 200 }}
        />
      </div>

      {shown.length === 0 ? (
        <p className="inline-note" style={{ padding: '18px 0' }}>
          {tab === 'fav' && !query ? '还没有收藏；点风格右下角的星标收藏。' : '没有匹配的风格'}
        </p>
      ) : (
        <div className="style-grid">
          {shown.map((preset) => {
            const fav = favorites.includes(preset.id)
            return (
              <div
                key={preset.id}
                role="button"
                tabIndex={0}
                className={activeId === preset.id ? 'style-card on' : 'style-card'}
                onClick={() => onPick(preset)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') onPick(preset)
                }}
              >
                <span className="style-card-label">{preset.label}</span>
                <button
                  type="button"
                  className={fav ? 'style-star on' : 'style-star'}
                  aria-label={fav ? `取消收藏 ${preset.label}` : `收藏 ${preset.label}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    setFavorites(toggleFavorite(preset.id))
                  }}
                >
                  {fav ? '★' : '☆'}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
