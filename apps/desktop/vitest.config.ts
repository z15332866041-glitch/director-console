import { defineConfig } from 'vitest/config'

// 渲染层组件用 React 17+ 自动 JSX runtime；vitest 默认是 classic，会导致 TSX 报 React is not defined
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    // 真机/数据库用例在并行负载下会超过默认 5s；统一放宽，避免误判失败
    testTimeout: 30000,
    hookTimeout: 30000,
    // 限制并发 worker：默认并行度下 vitest 的 onTaskUpdate 心跳会被长用例阻塞，
    // 出现 "Timeout calling onTaskUpdate" 的假失败（用例本身全过）
    maxWorkers: 2,
    minWorkers: 1
  }
})
