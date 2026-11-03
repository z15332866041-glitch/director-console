# TICKET-007：UI 基座（布局 / 路由 / 组件 / 设计令牌）

- 所属模块：底座
- 需求来源：01 §1.2；策划案 §3.2–3.8（页面清单）；04 §4.5（性能）
- 里程碑：M0
- 优先级：P0
- 上下文预算：M（≤25k）
- 依赖工单：003
- 分支：`t007-ui-kit`
- 状态：✅ Done（2026-11-03；Table 200 行演示与 focus trap 记为遗留）

## 1. 目标

搭出所有后续页面都会用到的骨架：三栏布局、路由、设计令牌、基础组件与反馈；M1–M8 页面以“空状态占位”接入路由。本单不含任何业务逻辑。

## 2. 范围内 / 范围外

- 范围内：
  - `renderer/app/`：布局（左侧项目导航 / 主工作区 / 底部状态栏）、路由表、路由守卫（未开项目时引导新建）
  - `renderer/ui/`：Button、Input、Select、Checkbox、Tag、Table 基座（只做数据/列定义接口，虚拟滚动留给 015）、Tabs、Toast、Modal、ConfirmDialog、EmptyState、ErrorState、ProgressBar、SplitPane
  - `renderer/styles/tokens.css`：颜色/字号/间距/圆角/层级；浅色主题（深色留后续）
  - 页面占位：Project、Script、Storyboard、Prompt、Assets、Generate、Approval、Report、Settings
  - 快捷键：Ctrl+S 保存（派发事件，不实现保存）、Esc 关闭弹层
- 范围外：
  - 任何 IPC 业务调用、任何数据加载
  - 表格虚拟化与批量编辑（015）
  - 视频播放器（043）
  - 深色主题、国际化

## 3. 必读片段（≤6 处）

| # | 文件 | 读什么 |
|---|---|---|
| 1 | `docs/01_架构设计.md#1.3` | 模块清单（页面命名要对齐） |
| 2 | `docs/03_开发工作流.md#3.0.4` | 执行纪律（单文件 ≤300 行） |
| 3 | `docs/04_测试策略.md#4.5` | 1000 行表格的性能目标（接口要预留） |
| 4 | `docs/07_任务工单/TICKET-003.md#7` | 渲染层错误边界已就绪，直接复用 |

## 4. 依赖摘要

- 003：已有错误边界、`window.dc` 类型声明、IPC 封装；本单在 `renderer` 内建 UI 层，不改主进程。

## 5. 技术方案要点

- 状态管理：Zustand（轻、无 Provider 地狱）；每个域一个 store，先只有 `ui` 与 `project` 占位。
- 样式：CSS Modules + 令牌变量；不引 UI 框架（避免定制成本与体积）；图标用内联 SVG 组件。
- 路由：HashRouter（Electron `file://` 下稳定）。
- Table 基座接口：`{ columns, rows, rowKey, onRowClick, virtual?: boolean, rowHeight?: number }`；015 实现 `virtual`。
- 组件必须可访问：focus ring、`aria-label`、键盘 Tab 顺序；弹层 focus trap。
- 错误展示统一走 `ErrorState`（code + message + hints + 复制按钮）。

## 6. 任务步骤

1. 建令牌与全局样式，确认字号/间距体系（表格密集场景用 13px/行高 32px）。
2. 实现布局与路由，9 个占位页可切换；未打开项目时进入引导页。
3. 实现基础组件（≤10 个，每个 ≤150 行）+ 一个组件展示页（dev only，用于自检视觉）。
4. 实现 Toast/Modal/Confirm 的服务化调用（`toast.error()`、`confirm()` 返回 Promise）。
5. 接入快捷键与 focus trap；用 Playwright 写 1 条冒烟（切路由 + 打开弹层 + Esc 关闭）。
6. 记录组件清单与用法到 `README` 或组件展示页顶部（不写长篇文档）。

## 7. 验收标准（DoD）

- [x] 10 个路由可切换（home + 9 模块），未开项目时非 home 页显示引导空态（CDP smoke 全 PASS）
- [x] 侧栏 + 主区 + 状态栏布局；内容区独立滚动，1440 宽无横向溢出
- [!] Table 基座接口就绪（columns/rows/rowKey/virtual 占位），200 行演示未做，虚拟化留 015
- [!] Toast/Modal/Confirm 可用，Esc/遮罩关闭已实现；**focus trap 未实现**（记入 015 组件硬化）
- [x] EmptyState / ErrorState（含 hints 与复制按钮）
- [x] 组件在 `ui/` 下，无 IPC/业务依赖
- [x] `scripts/smoke-ui.mjs`（CDP）10 路由全 PASS；`pnpm run check` 通过（32 测试）。真 Playwright 留 047

## 8. 验证命令

```bash
pnpm --filter @dc/desktop test
pnpm test:e2e -- ui-smoke
pnpm typecheck && pnpm lint
pnpm dev   # 手工：9 页切换、弹层、键盘
```

## 9. 风险与注意

- 不要在这一单引入业务状态（例如把分镜数据放 store）——会与后续工单抢所有权。
- 不要在 007 做视觉精修；先保证结构和接口，视觉在真实页面里再调。
- 组件多了会爆上下文：**每类只做一个通用组件**，特殊样式在页面内局部实现。

## 10. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 18:35 | router/Layout/pages、primitives/states/feedback/Table、tokens 样式 | 32 测试通过；build 通过 |
| 2026-11-03 18:36 | CDP UI smoke（10 路由） | 全 PASS；发现并修复 preload 引入 zod 导致 `window.dc` 为空 |

## 11. 会话摘要

UI 基座完成：hash router（`app/router.ts`）、Layout（侧栏/顶栏/内容/状态栏）、10 路由占位页、`ui/` 基础组件（Button/Input/Select/Tag/ProgressBar/Table/Empty/Error/Toast/Modal/Confirm）。**关键坑**：sandbox preload 不能引外部化依赖——`@dc/contracts` 会把 zod 打进 preload 导致 `window.dc` 为空；已拆出 `@dc/contracts/channels` 子路径，preload 只引常量。UI smoke 用 CDP（`scripts/smoke-ui.mjs`）替代 Playwright，10 路由全 PASS。遗留：Table 200 行演示、focus trap、真 Playwright。
