# TICKET-045：报告生成（生产报告 / 台词对账 / manifest.json）

- 所属模块：M4 报告
- 里程碑：M5 ｜ 优先级：P0 ｜ 预算：M
- 依赖：039、040、042、036
- 状态：✅ Done（2026-11-04）

## 1. 目标

一键汇总当前项目：分段/镜头/锁版/审批/生成结果/质检/用量/文件清单，输出可交付的 `报告/生产报告.md` 与 `报告/manifest.json`。

## 2. 技术方案要点

- 数据来源：segment/shot/approval/generation/prompt_rev + 质检 JSON + usage_log + 媒体清单。
- 产物：Markdown 报告（表格化概览、质检、用量、文件清单）+ manifest.json（counts/qc/usage/files）。
- 每次生成自动 Git 提交；`report.get` 读回最新产物。
- UI：报告页一键生成 + 预览。

## 3. 验收标准（DoD）

- [x] 报告含概览/质检/用量/文件清单
- [x] manifest.json 含计数、质检、用量、文件（sha256/字节）
- [x] 生成后自动提交
- [x] 无项目/无分段也能出报告（计数为 0）
- [x] 1 个服务测试；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-04 09:17 | `reportService` + 测试 | 通过 |
| 2026-11-04 09:18 | report IPC、报告页、路由 | check/build/smoke 通过 |

## 5. 会话摘要

生产报告落地：Markdown + manifest，覆盖概览/质检/用量/文件；报告页可一键生成并预览。
