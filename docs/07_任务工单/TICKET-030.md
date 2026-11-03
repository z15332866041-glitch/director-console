# TICKET-030：批次管理

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P1 ｜ 预算：S
- 依赖：027、029
- 状态：✅ Done（2026-11-03）

## 1. 目标

按段范围批量入队，形成可暂停/继续的批次，并看到完成/失败进度。

## 2. 技术方案要点

- `batch.range` 存 `{from,to,profileId,taskIds}`；创建时逐段取最新提示词入队（缺提示词直接报错）。
- 进度按 taskIds 查 generation 状态统计（queued/running/done/failed/cancelled）。
- 暂停：批次 paused + 未开始的 queued 置 cancelled；继续：批次 queued + cancelled 回 queued。
- UI：生成页批次区（范围、状态、进度、暂停/继续）。

## 3. 验收标准（DoD）

- [x] 按段范围创建批次并入队
- [x] 缺提示词时拒绝创建并指出段
- [x] 进度统计正确
- [x] 暂停取消未开始任务，继续恢复
- [x] 3 个服务测试；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:42 | `batchService` + 3 测试 | 通过 |
| 2026-11-03 19:43 | batch IPC、批次 UI | check/build/smoke 通过 |

## 5. 会话摘要

批次可按段范围批量入队、暂停/继续、看进度；缺提示词会拒绝并指明段。遗留：批次成本估算与自动重试未做（031+）。
