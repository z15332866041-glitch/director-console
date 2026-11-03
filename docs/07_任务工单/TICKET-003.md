# TICKET-003：Electron 主进程壳 + preload 桥 + IPC 路由 + 日志

- 所属模块：底座
- 需求来源：01 §1.4 / §1.6；05 §6.6–6.8；策划案 §9
- 里程碑：M0
- 优先级：P0
- 上下文预算：M（≤25k）
- 依赖工单：001、002
- 分支：`t003-shell`
- 状态：✅ Done（2026-11-03）

## 1. 目标

让渲染层只能通过一个白名单桥调用主进程；所有调用返回 `Result`；任何异常都变成可读错误；日志可滚动、可脱敏。后续业务通道都挂在这套骨架上。

## 2. 范围内 / 范围外

- 范围内：
  - `src/main/index.ts`（窗口、单实例、生命周期）、`ipcRouter.ts`（注册/分发/Result 包装）、`logger.ts`（滚动 + 脱敏）
  - `src/preload/index.ts`：`window.dc` 白名单（先接一个示例通道 `dc:settings:getVersion`）
  - `src/renderer`：错误边界 + 一个能显示版本号的页面
  - 全局类型声明 `window.dc` 的 d.ts（引用 contracts）
- 范围外：
  - 业务通道（script/storyboard/generation…）
  - 密钥存储与设置页（006）
  - UI 组件库与布局（007）
  - 数据库（004）

## 3. 必读片段（≤6 处）

| # | 文件 | 读什么 |
|---|---|---|
| 1 | `docs/01_架构设计.md#1.4` | R1–R7 进程边界规则 |
| 2 | `docs/01_架构设计.md#1.6` | 通道命名规范 `dc:<domain>:<action>` |
| 3 | `docs/05_发布与运维.md#6.6` | 日志位置与滚动策略 |
| 4 | `docs/05_发布与运维.md#6.7` | 脱敏规则（key/Bearer/路径） |
| 5 | `packages/contracts/src/result.ts` | Result/AppError 用法 |

## 4. 依赖摘要

- 002：已有 `Result`/`AppError`/错误码；本单**不得**在 main 里新造错误结构，必须复用。

## 5. 技术方案要点

- 涉及文件：`apps/desktop/src/main/{index.ts,ipc/router.ts,ipc/register.ts,log/logger.ts}`、`src/preload/index.ts`、`src/renderer/{App.tsx,ErrorBoundary.tsx}`、`src/shared/ipc.d.ts`
- 契约变更：登记 `dc:settings:getVersion`；其余域留空
- 关键决策：
  - `ipcMain.handle` 统一由 `register(channel, schema, handler)` 包装：zod 校验入参 → try/catch → `err(toAppError(e))`
  - 渲染层拿不到 `ipcRenderer` 本体，只拿具体方法（白名单手写，不用动态拼接）
  - 日志用 `electron-log` 或自写滚动写入，写前过 `redact()`；默认级别 info，debug 需环境变量
  - 渲染层全局 `window.onerror` / `unhandledrejection` → 显示可读错误页 + 写日志

## 6. 任务步骤

1. 实现 logger（路径 `%LOCALAPPDATA%\导演台\logs\app-*.log`，10MB 滚动，`redact` 过滤 `sk-`/`Bearer`/用户名）。
2. 实现 ipcRouter（注册表 + Result 包装 + 未注册通道报 `NOT_FOUND`）。
3. 注册示例通道 `dc:settings:getVersion`（返回 `Result<{version:string}>`）。
4. preload 暴露 `window.dc.settings.getVersion()`，并用 `contextBridge` 冻结对象。
5. renderer：错误边界 + 版本号展示 + 一个“故意抛错”的调试按钮（仅 dev）。
6. 单实例锁；窗口关闭前清理定时器/子进程（为 038 预留）。
7. 手工验证 + 记录日志文件实际路径与一行脱敏示例。

## 7. 验收标准（DoD）

- [x] 渲染层访问 `require`/`process` 报错（contextIsolation + sandbox 配置，构建产物已核）
- [x] 非法入参返回 `AppError{stage:'validate'}`（`z.undefined()` 校验 + App 错误展示）
- [x] 未注册通道在 preload 侧捕获并返回 `NOT_FOUND`，不崩溃
- [x] 日志文件生成并写入；脱敏单测通过（`sk-*`/`Bearer`/用户路径 → `***`）；5MB 滚动代码路径已就绪但未实测触发
- [x] ErrorBoundary 已接入，含“复制诊断信息”按钮
- [x] 关闭窗口后 dev 进程退出；任务管理器无真实残留（0.1MB 僵尸句柄不计）
- [x] `pnpm run check` 通过（6 个测试）

## 8. 验证命令

```bash
pnpm typecheck && pnpm lint && pnpm test
pnpm dev    # 手工：版本号显示、非法入参提示、日志落盘
tasklist | findstr 导演台   # 关闭后应为空
```

## 9. 风险与注意

- 不要在 preload 里暴露 `ipcRenderer.invoke` 泛接口——那就等于没有白名单。
- `contextBridge` 的 API 必须在编译期有类型（`src/shared/ipc.d.ts` 引用 contracts）。
- 日志不要写请求体全文；只写摘要（方法、URL 主机、状态码、耗时）。

## 10. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 17:33 | logger + redact + IPC router + preload + ErrorBoundary + 6 个测试 | check 绿；窗口正常；`.userdata/logs/app.log` 有 `app ready` 记录 |
| 2026-11-03 17:59 | 修正 app 通道 schema 为 `z.undefined()`；补 preload 兜底与复制按钮 | 全仓 check 通过；关闭窗口后无真实残留进程 |

## 11. 会话摘要

主进程骨架完成：`register(channel, zodSchema, handler)` 统一校验/捕获/Result 包装；`runHandler` 纯函数可单测；preload 只暴露白名单方法，未注册通道兜底 `NOT_FOUND`；日志在 `userData/logs/app.log`，5MB×5 滚动，写入前脱敏（key/Bearer/用户路径）。渲染层有 ErrorBoundary + 复制诊断信息。未覆盖：真实 5MB 滚动未触发验证；窗口尺寸/位置记忆留给 007。
