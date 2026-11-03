# TICKET-014：分镜生成（全片 / 按场分批）

- 所属模块：M3 分镜
- 里程碑：M2 ｜ 优先级：P0 ｜ 预算：M
- 依赖：011、013
- 状态：✅ Done（2026-11-03；真实 LLM 待 Key）

## 1. 目标

把结构化剧本变成可生成的分镜表：镜头（景别/机位/画面/台词/时长）→ 整镜装段 → `segment`/`shot` 落库 + `剧本/分镜.json` + 提交。

## 2. 技术方案要点

- Prompt 要求严格 JSON（shots + notes），单镜 1–20s，由 013 的 `planSegments` 决定能否装下。
- 全片：一次生成；分批：prompt 限定场次范围，结果再按 `sceneIndex` 过滤，段号加 1000 偏移避免覆盖全片段号。
- 落库：先删本项目旧 segment/shot，再事务插入；内容窗超限 → `VALIDATION` 并指出镜头。
- 落盘：`剧本/分镜.json`（段号、timing、镜头明细）。
- 失败：未抽取 → 明确提示；单镜超窗 → 报错不切割。

## 3. 验收标准（DoD）

- [x] 全片生成段/镜并落库，段内不超内容窗
- [x] 分批按场过滤，只写本批镜头（段号偏移）
- [x] 单镜超窗 → `VALIDATION`，不静默切割
- [x] `剧本/分镜.json` 落盘并自动提交
- [x] 未做抽取 → 可读错误
- [x] mock LLM 覆盖成功/超窗/分批；`pnpm run check` 通过
- [x] 分镜页“生成全片/生成本批”入口
- [!] 真实 LLM 生成质量待 Key 后验收

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 18:58 | `storyboardPrompt`、`storyboardService`、3 单测 | 测试通过 |
| 2026-11-03 19:01 | storyboard IPC、分镜页、App 路由接入 | check 绿；build/smoke 通过 |
| 2026-11-03 19:01 | 修复 SQLite 无 `db.transaction`（改 BEGIN/COMMIT）、镜头排序断言 | 全绿 |

## 5. 会话摘要

分镜生成链路完成：LLM 出镜头 → planSegments 装段 → segment/shot 落库 → 分镜.json → 提交。分批用场次过滤 + 段号偏移。真实生成质量待配 Key。
