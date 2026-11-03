# TICKET-038：Python sidecar 框架

- 所属模块：M4 引擎
- 里程碑：M5 ｜ 优先级：P0 ｜ 预算：M
- 依赖：003
- 状态：✅ Done（2026-11-03）

## 1. 目标

为 ASR/OCR/人脸提供统一的 Python 子进程：行分隔 JSON-RPC、超时、错误码、健康检查；打包约定先定死。

## 2. 技术方案要点

- Python：`engine/sidecar/main.py`，stdin/stdout 行 JSON；方法 `ping/echo/sleep`；未知方法返回 -32601。
- Node：`createSidecar` spawn python，请求排队 + 30s 超时，退出/启动失败回填错误。
- 健康检查：`engine.ping` IPC，设置页“引擎自检”按钮。
- 打包：PyInstaller onedir → `engine/sidecar/dist/sidecar/`，Electron 以 `extraResources/sidecar/` 携带；开发用 `python main.py`。
- 协议与打包约定写在 `engine/sidecar/README.md`。

## 3. 验收标准（DoD）

- [x] ping/echo 端到端通过（真实 spawn python）
- [x] 未知方法返回可读错误
- [x] 超时/退出/启动失败有错误回填
- [x] 设置页可自检并显示版本
- [x] 2 个测试；check/build/smoke 通过
- [!] PyInstaller 打包产物未构建（047 打包阶段验证）

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 20:04 | sidecar.py + 客户端 + 2 测试 | 通过 |
| 2026-11-03 20:04 | engine.ping IPC、设置页自检 | check/build/smoke 通过 |

## 5. 会话摘要

sidecar 框架可跑：真实 Python 子进程、超时、错误、自检。ASR/OCR/人脸后续只需加方法。打包产物待 047 验证。
