# TICKET-001：工程骨架与仓库初始化

- 所属模块：底座
- 需求来源：01 §1.2 / §1.8；03 §3.4
- 里程碑：M0
- 优先级：P0
- 上下文预算：M（≤25k）
- 依赖工单：无
- 分支：`t001-scaffold`
- 状态：✅ Done（2026-11-03；1 项 GUI 启动因会话环境受限未验证，见 §9）

## 1. 目标

建立可安装、可编译、可测试、可提交的工程骨架，并把文档体系纳入版本管理；产出环境自检脚本，让后续每张工单都有可执行的验证入口。

## 2. 范围内 / 范围外

- 范围内：
  - 仓库根 `director-console/`：`pnpm-workspace.yaml`、`package.json`、`tsconfig.base.json`、`.editorconfig`、`.gitignore`、`README.md`
  - `apps/desktop`：electron-vite 配置、main/preload/renderer 三个空入口（能起窗口）
  - `packages/contracts`、`packages/core`、`packages/adapters`：空包 + tsconfig + vitest 配置
  - `scripts/env-check.ps1`：Node/pnpm/Python/Git/磁盘/工作区可写性检查
  - `git init` + 首次提交（含 docs/、模板、原始需求文档）
- 范围外（本单不做）：
  - 任何业务功能、任何 IPC 通道、任何 DB
  - 样式体系 / 组件库（007 做）
  - 签名、打包配置（047 做）
  - 不安装 better-sqlite3（等 004，需要编译工具链，单独评估）

## 3. 必读片段（≤6 处）

| # | 文件 | 读什么 |
|---|---|---|
| 1 | `docs/01_架构设计.md#1.2` | 目录结构（照此建） |
| 2 | `docs/01_架构设计.md#1.8` | 依赖与版本策略 |
| 3 | `docs/03_开发工作流.md#3.4` | 本地门禁命令（要能在 001 跑通） |
| 4 | `docs/05_发布与运维.md#6.8` | 启动自检清单（env-check 对齐） |
| 5 | `docs/06_风险与决策日志.md#ADR-001` | 技术栈提案（按方案 A 搭） |

## 4. 依赖摘要

- 无依赖工单。唯一外部前提：P0-1 已解除（工作区可写、命令可执行）。

## 5. 技术方案要点

- 涉及文件：`pnpm-workspace.yaml`、`package.json`、`apps/desktop/{electron.vite.config.ts,src/main/index.ts,src/preload/index.ts,src/renderer/index.tsx}`、各 package 的 `package.json/tsconfig.json`、`scripts/env-check.ps1`
- 契约变更：无（contracts 只有空入口，内容在 002）
- 关键约定：
  - TS `strict: true`、`noUncheckedIndexedAccess: true`
  - Electron：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`
  - 所有包用 `workspace:*` 互相引用
  - 统一 Node 24 / pnpm 12，版本写进 `engines`（未引入 .nvmrc，Windows 单机够用）

## 6. 任务步骤

1. 跑 `scripts/env-check.ps1`（先手写脚本），确认 P0-1 已解除、Node/pnpm/Python/Git 版本达标。
2. 建目录与 workspace 配置，三包 + 应用各自可独立 `tsc --noEmit`。
3. 配 electron-vite，起一个空窗口（标题 `导演台`，显示版本号）。
4. 配 ESLint + Prettier + Vitest，放一个占位测试（如 `core` 的 `smoke.test.ts`）保证 `pnpm test` 非空。
5. `git init`，写入 `.gitignore`（`node_modules/ dist/ out/ *.mp4 engine/models/ tests/corpus/ .env.local`），首次提交。
6. 在本工单记录首次提交哈希与环境自检输出（≤5 行）。

## 7. 验收标准（DoD）

- [x] `pnpm install` 成功，`pnpm -r typecheck` 全绿
- [x] `pnpm lint`、`pnpm test` 通过（core 2 个真实测试）
- [!] `pnpm dev` 能起窗口 —— **环境受限未验证**：构建产物完整，但本会话 Electron 启动即 0xC0000005（见 §9），需用户在本机桌面终端跑一次确认
- [x] `scripts/env-check.ps1` 6 项全 PASS（Node 24.21 / pnpm 12.3.4 / git 2.55 / Python 3.12.14 / 可写 / 语料 104 文件）
- [x] `git log --oneline` 有初始提交，`docs/` 已入库，源码目录结构符合 01 §1.2
- [x] `.gitignore` 已排除媒体/模型/语料/环境文件
- [x] README 写明：如何启动、如何验证、如何找到下一张工单

## 8. 验证命令

```bash
pnpm install
pnpm -r typecheck
pnpm lint
pnpm test
pnpm dev            # 手工：窗口出现、标题正确、可关闭
git log --oneline
pwsh ./scripts/env-check.ps1
```

## 9. 风险与注意

- **P0-1 已解除**（命令可用），但本会话仍有两个环境坑（已在实现记录里验证）：
  1. DSH 会话会注入 `ELECTRON_RUN_AS_NODE=1`，直接跑 Electron 会在 `electron.app` 处 `undefined` 崩溃。用户本机终端不受影响；Agent 会话内如需启动，必须清除该变量。
  2. 本会话内 Electron 启动即 `0xC0000005` 访问冲突（最小空应用同样崩），判定为会话/桌面环境限制，不是项目代码问题 → GUI 冒烟留给用户本机。
- Electron 下载走 `npmmirror`（`.npmrc` 已配），首次 `pnpm install` 约 30 分钟；后续复用缓存。
- 不要在 001 装 better-sqlite3（原生编译失败会拖死骨架）。
- 不要提前写业务代码，骨架越干净后面越省上下文。

## 10. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 14:35 | 写入 workspace/TS/ESLint/Vitest/electron-vite 骨架 + 三包 + env-check | `pnpm install` 成功（pnpm 12 需 `approve-builds --all` 才跑 electron/esbuild postinstall） |
| 2026-11-03 15:11 | `pnpm -r typecheck` / `pnpm lint` / `pnpm test` / `electron-vite build` | 全绿；build 产出 `out/main`、`out/preload`、`out/renderer`（renderer 642KB 待 015 再优化） |
| 2026-11-03 15:14 | `git init` + 首次提交 | 见 `git log`；`.gitignore` 排除 node_modules/out/媒体/语料 |
| 2026-11-03 15:20 | GUI 启动尝试 5 种参数组合 | 均 `0xC0000005`；最小 Electron 空应用同样崩 → 记为会话环境限制 |

## 11. 会话摘要

骨架已就绪：pnpm workspace（`apps/desktop` + `packages/{contracts,core,adapters}`）、TS strict + ESLint + Vitest、electron-vite（main/preload/renderer）、`scripts/env-check.ps1`（6 项 PASS）。`pnpm check` 全绿，`pnpm build` 产出 out/*。技术栈按 ADR-001 落地（Electron 38 + React 19 + Vite 7 + TS 5.9）。关键坑：pnpm 12 默认拦构建脚本，需 `pnpm approve-builds --all`；DSH 会话注入 `ELECTRON_RUN_AS_NODE=1` 且 Electron GUI 在本会话崩溃，GUI 冒烟待用户本机确认。下一步 TICKET-002 契约包。
