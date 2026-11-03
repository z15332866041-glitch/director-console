# TICKET-034：重试策略

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P1 ｜ 预算：S
- 依赖：028、033
- 状态：✅ Done（2026-11-03）

## 1. 目标

可重试错误自动指数退避重试，不可重试直接失败；次数/退避可配，重试写审计。

## 2. 技术方案要点

- 执行器失败返回 `retryable`（来自 AppError）；仅 `retryable=true` 重试。
- `runQueue` 支持 `maxAttempts`（默认 3）、`baseDelayMs`（默认 1000，指数退避 2^(n-1)）；也可用 setting `retry.maxAttempts/retry.baseDelayMs`。
- 每次重试回调 `onRetry` → IPC 写审计 `generation.retryAttempt`。
- 结果返回 `{processed, failed, retried}`。

## 3. 验收标准（DoD）

- [x] 可重试错误重试到成功，retried 计数正确
- [x] 不可重试错误只调用一次
- [x] 重试次数用尽后 failed + error_code
- [x] 退避延迟可配（测试用 0 延迟）
- [x] 重试写审计
- [x] 2 个新测试；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:53 | `runQueue` 重试循环 + executor retryable + 2 测试 | 通过 |
| 2026-11-03 19:53 | 修复重试块未替换（格式差异） | 通过 |

## 5. 会话摘要

重试策略完成：只重试可恢复错误，指数退避，次数可配，重试入审计。遗留：并发上限未与批次联动（035 错误恢复时处理）。
