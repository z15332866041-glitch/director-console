# TICKET-027：生成调度 + 队列

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P0 ｜ 预算：M
- 依赖：024、026
- 状态：✅ Done（2026-11-03；执行器待 028）

## 1. 目标

按段建生成任务并排队：版本递增、状态机（queued/running/done/failed/cancelled）、失败可重试、可取消；执行器抽象出来供 028 接 RunningHub。

## 2. 技术方案要点

- `generation` 表：segment_id + version 唯一，request 存 prompt/references/audio 降级记录。
- `enqueue`：段存在校验、版本 = MAX+1；profile 有 capability 时写 `audio:{requested,effective,degradedReason}`，audioSlots=0 记 `no_audio_slot`。
- `runQueue(executor, concurrency)`：循环取 queued → running → done/failed；执行器返回成功文件或错误码。
- `cancel`（done 不可取消）、`retry`（仅 failed/cancelled）。
- UI：生成页队列表 + 取消/重试；入队从该段最新提示词取文本。

## 3. 验收标准（DoD）

- [x] 入队版本递增、按段校验
- [x] 队列运行：成功写 file、失败写 error_code
- [x] 失败可重试回 queued；queued 可取消
- [x] 无音频槽位档案写入 `degradedReason: no_audio_slot`
- [x] 并发参数生效（默认 1）
- [x] UI 队列可见、可取消/重试
- [x] 3 个服务测试；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:34 | `generationService` + 3 测试 | 通过 |
| 2026-11-03 19:35 | generation IPC、队列 UI | check/build/smoke 通过 |
| 2026-11-03 19:35 | 修复 enqueue 查询未绑定参数 | 通过 |

## 5. 会话摘要

生成队列层完成：入队/运行/取消/重试/降级记录，执行器可注入。真实 RunningHub 提交与轮询留给 028；当前 UI 明确“只入队”。
