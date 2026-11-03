# TICKET-026：RunningHub 工作流档案

- 所属模块：M3 生成
- 里程碑：M4 ｜ 优先级：P0 ｜ 预算：M
- 依赖：023
- 状态：✅ Done（2026-11-03）

## 1. 目标

导入 ComfyUI API JSON 作为工作流档案：识别文本/图片/音频可写槽位，保存映射与能力摘要；无音频槽位必须显式提示。

## 2. 技术方案要点

- 探测：遍历节点 `class_type` + `inputs` 字符串字段；CLIPTextEncode→text、LoadImage→image、LoadAudio→audio；扩展名/字段名兜底；数组（连线）跳过。
- 存储：`workflow_profile`（source_graph/needed_slots/mapping/capability），slot_policy=derive。
- 能力：`{textSlots,imageSlots,audioSlots}`；audioSlots=0 → UI 提示“参考音频不会注入”。
- 更新：允许人工修正 mapping 并重算 capability。

## 3. 验收标准（DoD）

- [x] 文本/图片/音频槽位识别正确（含节点与字段名）
- [x] 非法 JSON 给出可读错误；无槽位拒绝导入
- [x] 档案落库并可列表；能力摘要正确
- [x] mapping 可更新并重算能力
- [x] audioSlots=0 显式提示
- [x] 4 个测试；check/build/smoke 通过

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:31 | `workflowProbe` + `workflowService` + 4 测试 | 通过 |
| 2026-11-03 19:32 | workflow IPC、生成页档案区 | check/build/smoke 通过 |

## 5. 会话摘要

工作流档案可导入、可列、可改映射；槽位探测按 ComfyUI 结构推断，无音频槽位有显式降级提示。遗留：真实 RunningHub 拉取 workflow JSON 未接（028 起）。
