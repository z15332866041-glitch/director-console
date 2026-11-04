/** 主题：默认浅色（鸿蒙/苹果色板），深色走 :root[data-theme="dark"]。localStorage 持久化。 */

export type Theme = 'light' | 'dark'

export const THEME_KEY = 'dc-theme'

export function isTheme(v: unknown): v is Theme {
  return v === 'light' || v === 'dark'
}

export function readTheme(): Theme {
  try {
    const v = window.localStorage.getItem(THEME_KEY)
    return isTheme(v) ? v : 'light'
  } catch {
    return 'light'
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset['theme'] = theme
}

export function saveTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_KEY, theme)
  } catch {
    /* 隐私模式写不进去也能用 */
  }
}

/** 启动时调用：读出偏好并落到 <html data-theme>，避免首屏闪白/闪黑。 */
export function initTheme(): Theme {
  const theme = readTheme()
  applyTheme(theme)
  return theme
}

export function toggleTheme(): Theme {
  const next: Theme = (document.documentElement.dataset['theme'] === 'dark' ? 'light' : 'dark') as Theme
  applyTheme(next)
  saveTheme(next)
  return next
}
