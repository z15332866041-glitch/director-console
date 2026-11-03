# TICKET-035：错误恢复 / 断点续跑

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P1 ｜ 预算：S
- 依赖：034
- 状态：✅ Done（2026-11-03）

## 1. 目标

进程中断后不留“假运行”任务：启动/打开项目时把 running 回收为 failed（INTERRUPTED），批次状态对账，恢复动作写审计。

## 2. 技术方案要点

- `generation.recover`：`running → failed, error_code='INTERRUPTED'`，返回回收数量。
- `batch.reconcile`：queued 批次若已无 queued/running 任务 → `finished` 并写 ended_at。
- 项目创建/打开后自动执行恢复；`generation.recover` 也可手动触发。
- 审计写 `project.recover`（回收数、完成批次数）。

## 3. 验收标准（DoD）

- [x] running 任务回收为 failed + INTERRUPTED
- [x] 批次在任务全部结束后对账为 finished
- [x] 打开项目自动恢复并写审计
- [x] 手动“恢复中断任务”按钮
- [x] 2 个测试（回收/对账）；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:55 | recover/reconcile + 2 测试 | 通过 |
| 2026-11-03 19:56 | 打开项目钩子、UI 按钮 | check/build/smoke 通过 |

## 5. 会话摘要

断点恢复完成：中断任务显式失败而非卡 running，批次自动对账，恢复入审计。遗留：断点续跑只做“失败可重试”，未做自动续跑。
