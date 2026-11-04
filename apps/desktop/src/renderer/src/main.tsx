import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import ErrorBoundary from './ErrorBoundary'
import { initTheme } from './ui/theme'
import './styles.css'
import './pages.css'

// 首屏渲染前先把主题落到 <html data-theme>，避免闪白/闪黑
initTheme()

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
)
