# TICKET-019：提示词编辑（手改 + 版本）

- 所属模块：M2 提示词
- 里程碑：M3 ｜ 优先级：P0 ｜ 预算：S
- 依赖：018
- 状态：✅ Done（2026-11-03）

## 1. 目标

提示词可逐段手改并保存；每次渲染/手改都记 rev，旧版本不丢；明确“重渲染会覆盖手改”。

## 2. 技术方案要点

- 版本表 `prompt_rev`：segment_id + rev + text + style_id + style_version + created_by。
- 渲染：写 `提示词/段-XXX.md` 并插入 `created_by=template` 的 rev。
- 手改：`prompt.save` 校验非空、段存在 → 插入 `created_by=manual` 的 rev → 写文件 → 提交 `[④提示词] 手改: 第 N 段 revK`。
- 列表：每段取最新 rev，返回 text/rev/styleId/edited。
- UI：textarea 编辑 + 单段保存；提示重渲染会覆盖但保留历史。

## 3. 验收标准（DoD）

- [x] 渲染后 `list` 返回 rev=1、edited=false
- [x] 手改保存 rev=2、edited=true，文件同步
- [x] 空文本 → `VALIDATION`；不存在的段 → `NOT_FOUND`
- [x] 重渲染生成新 rev，旧 rev 保留
- [x] UI 可编辑/保存/查看 rev
- [x] 5 个服务测试；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:15 | `list/save` + prompt_rev + IPC + 编辑页 | 5 测试通过 |
| 2026-11-03 19:16 | build + smoke | 通过 |

## 5. 会话摘要

提示词可手改并版本化：渲染与手改都进 `prompt_rev`，文件镜像最新版；UI 支持逐段编辑保存。遗留：rev 对比/回滚 UI 未做（020/021 处理）。
