# TICKET-032：提交前预检

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P0 ｜ 预算：S
- 依赖：027、031
- 状态：✅ Done（2026-11-03）

## 1. 目标

提交前把阻断项一次查清：缺提示词、缺参考图、无音频槽位、未锁版、超预算、无档案；error 阻断、warn 可见。

## 2. 技术方案要点

- `preflight.check`：范围内分段逐条检查。
- error：`NO_SEGMENT`、`NO_PROMPT`、`REF_MISSING`、`NO_PROFILE`（选了不存在的档案）。
- warn：`NO_REF`、`NOT_LOCKED`、`NO_AUDIO_SLOT`、`OVER_BUDGET`、未选档案。
- `canProceed = errors === 0`；UI 预检结果分级展示，有 error 时禁用“创建批次”。

## 3. 验收标准（DoD）

- [x] 缺提示词阻断
- [x] 参考图缺文件阻断
- [x] 无音频槽位/未锁版/未绑参考/超预算为 warn
- [x] 未选档案给出提示
- [x] canProceed 与 error 一致
- [x] UI 预检 + 阻断批次创建
- [x] 3 个服务测试；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:47 | `preflightService` + 3 测试 | 通过 |
| 2026-11-03 19:48 | preflight IPC、生成页预检 | check/build/smoke 通过 |

## 5. 会话摘要

提交前预检完成：阻断项与警告分开，批次创建受 error 阻断。遗留：预检结果未持久化（033 审计可记录）。
