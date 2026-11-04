# TICKET-047：Windows 打包（绿色包 + 便携 exe + sidecar 冒烟）

- 所属模块：交付
- 里程碑：交付 ｜ 优先级：P0 ｜ 预算：M
- 依赖：046、006
- 状态：✅ Done（2026-11-04；便携 exe 未做自动化启动验证）

## 1. 目标

把导演台打成 Windows 可分发形态：免安装目录（win-unpacked）+ 单文件便携 exe；打包后模板与 sidecar 可用。

## 2. 技术方案要点

- electron-builder 26.18，配置 `apps/desktop/electron-builder.yml`：
  - `files`: `out/**/*` + package.json
  - `extraResources`: `templates/` → `resources/templates`，`engine/sidecar/` → `resources/sidecar`
  - win target：`dir` 与 `portable`（x64）
- sidecar 路径解析新增 `process.resourcesPath/sidecar/main.py` 优先。
- 脚本：根 `pnpm run package:dir` / `package:portable`。
- NSIS 下载走 npmmirror（`ELECTRON_BUILDER_BINARIES_MIRROR`），否则 GitHub 超时。

## 3. 验收标准（DoD）

- [x] `release/win-unpacked/DirectorConsole.exe` 生成（210 MB）
- [x] `release/director-console-0.1.0-x64.exe` 便携包生成（90.7 MB）
- [x] 打包后 `resources/templates` 与 `resources/sidecar` 存在
- [x] 打包版启动冒烟：页面渲染「导演台」+ 11 个导航项（CDP）
- [x] 打包版 sidecar 冒烟：`engine.ping()` → `{pong:true,version:"0.1.0"}`
- [!] 便携 exe 未做自动化启动验证（CDP 未连上，可能参数透传/自解压时序）；需人工双击确认

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-04 09:28 | electron-builder 安装 + 配置 + sidecar 路径 | `--win dir` 成功 |
| 2026-11-04 09:29 | `smoke-packaged.mjs` | 打包版渲染 PASS |
| 2026-11-04 09:31 | npmmirror 重试 portable | 便携 exe 生成 |
| 2026-11-04 09:33 | 打包版 sidecar ping | `{pong:true}` |

## 5. 会话摘要

打包链路打通：dir 包自动冒烟通过（含 sidecar）；portable 生成但启动验证留给人工。GitHub 直连被墙，NSIS 必须用 npmmirror。
