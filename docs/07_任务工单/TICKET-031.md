# TICKET-031：成本记录与估算

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P1 ｜ 预算：S
- 依赖：028、030
- 状态：✅ Done（2026-11-03；真实成本字段待联调）

## 1. 目标

记录每次生成成本（单位 + 数值），按单位汇总；支持单任务预估与预算上限，超预算显式提示。

## 2. 技术方案要点

- `generation.cost` 存 `{amount, unit: credit|usd|cny}`；执行器可回传 cost 与 elapsedMs。
- `cost.summary`：按 unit 汇总、done/failed 计数、perTaskEstimate/budget（setting 表）。
- `cost.setEstimate`：写 `cost.perTaskEstimate` / `cost.budget`。
- 超预算：`budget > 0 && spent > budget`。
- UI：生成页成本卡（汇总/预估/预算/超限提示）。

## 3. 验收标准（DoD）

- [x] 成本按单位汇总，坏记录忽略不崩
- [x] done/failed 计数正确
- [x] 预估与预算持久化（setting）
- [x] 超预算提示
- [x] UI 可查看/设置
- [x] 2 个服务测试；check/build/smoke 通过
- [!] 真实供应商 cost 字段未联调；当前执行器只记 elapsedMs

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:45 | `costService` + 2 测试 | 通过 |
| 2026-11-03 19:46 | cost IPC、成本卡 UI | check/build/smoke 通过 |

## 5. 会话摘要

成本层完成：汇总/预估/预算/超限；真实成本待 RunningHub 联调回填。批次预估未强制绑定，031 只提供单任务基准。
