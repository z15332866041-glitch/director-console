import { defineConfig } from 'vitest/config'

// 渲染层组件用 React 17+ 自动 JSX runtime；vitest 默认是 classic，会导致 TSX 报 React is not defined
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node'
  }
})
