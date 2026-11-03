# TICKET-016：分镜校验（帧/余量/首尾镜/台词覆盖）

- 所属模块：M3 分镜
- 里程碑：M2 ｜ 优先级：P0 ｜ 预算：S
- 依赖：013、015
- 状态：✅ Done（2026-11-03）

## 1. 目标

生成后自动/手动校验分镜：帧数合法、内容窗不超、单镜不超限、首镜机位提示、末镜留白提示、台词覆盖率；结果分级可解释并落盘。

## 2. 技术方案要点

- 纯函数 `validateStoryboard`（packages/core）：输入段 timing + 镜头，输出 issues（error/warn/info）。
- 校验项：
  - `FRAME_MISMATCH`：frames 必须等于 17n+5 期望
  - `ACTUAL_MISMATCH` / `CONTENT_MISMATCH`：actual=frames/24、content=actual−1
  - `OVERFLOW`：段内 used ≤ content
  - `SHOT_TOO_LONG` / `BAD_DURATION`
  - `FIRST_SHOT_MOTION`：首镜未写机位（提示确认静止起幅）
  - `LAST_SHOT_HOLD`：末镜有台词（提示确认可停）
  - `DIALOGUE_MISSING`：抽取台词未出现在分镜 line 中
- 服务：读 segment/shot + extraction，跑校验，写 `剧本/校验报告.json` 并提交。
- UI：分镜页“校验”按钮，按 level 着色列出问题。

## 3. 验收标准（DoD）

- [x] 帧数/实际时长/内容窗三项一致性校验
- [x] 段内容超窗、单镜超 14s 报 error
- [x] 首镜无机位、末镜有台词报 warn
- [x] 台词覆盖缺失报 warn（列出示例）
- [x] 报告落盘 `剧本/校验报告.json`
- [x] UI 可触发并查看分级结果
- [x] 纯函数 6 单测 + 服务 2 测试；`pnpm run check` 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:06 | `validate.ts` + 6 单测 | core 15 测试通过 |
| 2026-11-03 19:07 | service.validate + IPC + UI + 2 测试 | check 绿；build/smoke 通过 |

## 5. 会话摘要

校验器覆盖帧/余量/容量/首尾镜/台词覆盖，问题分级并可解释；报告写 `剧本/校验报告.json`。首镜静止与末镜可停只能做提示（数据里没有运动字段），017 锁版前人工确认。
