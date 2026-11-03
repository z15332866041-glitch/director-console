# TICKET-017：分镜锁版 + 版本

- 所属模块：M3 分镜
- 里程碑：M2 ｜ 优先级：P0 ｜ 预算：S
- 依赖：016
- 状态：✅ Done（2026-11-03）

## 1. 目标

把校验通过的分镜固化成版本：error 阻断、warn 记录、版本号递增、快照文件 + Git tag、锁后禁改。

## 2. 技术方案要点

- 锁版前先 `validate`；`errors > 0` → `VALIDATION`，附前 3 条错误。
- 版本号 = `MAX(current_version)+1`；全部分段 `status='locked'`、`current_version=version`。
- 快照：`剧本/分镜.v{n}.json`（含 warnings/issues/segments/lockedAt）。
- Git：提交 `[③分镜] 锁版 v{n}（warn m）` + tag `分镜-v{n}`（无 Git 时锁版仍生效）。
- 锁后 `save` 与 `generate` 均拒绝，提示“已锁版”。

## 3. 验收标准（DoD）

- [x] 有 error 时锁版被拒绝并给出原因
- [x] warn 数量与明细写入快照
- [x] 版本号从 1 递增，分段 status=locked
- [x] 快照文件落盘，Git tag 创建
- [x] 锁版后保存/重新生成被拒
- [x] UI 锁版按钮 + 二次确认 + 显示版本
- [x] 8 个 service 测试；`pnpm run check` 通过；build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:09 | `lock` 服务 + 锁后守卫 + IPC + UI | 8 测试通过 |
| 2026-11-03 19:10 | build + smoke | 通过 |

## 5. 会话摘要

分镜可锁版：校验 error 阻断，warn 入快照；版本递增并写 `分镜.v{n}.json`、打 `分镜-v{n}` tag；锁后禁止改/重生成。M1 分镜链路闭环。
