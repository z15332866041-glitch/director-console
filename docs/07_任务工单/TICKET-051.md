# TICKET-051：H3 音频槽位接入（探测槽位 / role 互斥 / 无槽显式阻断）

- 所属模块：M5 音色
- 里程碑：M5 ｜ 优先级：P0 ｜ 预算：M
- 依赖：050、029
- 状态：✅ Done（2026-11-04；真实 H3 工作流未联调）

## 1. 目标

把 050 算出的参考音频注入 RunningHub 工作流的音频槽；没有音频槽时显式阻断，不静默丢音频。

## 2. 技术方案要点

- 生成请求新增 `audioRefs`，入队时写入 `generation.request.audio`（requested/effective/clips）。
- 档案能力 `audioSlots`（L2 体检的 audio 槽位计数）：
  - `requested > 0 且 slots === 0` → **入队即抛 VALIDATION**，提示换工作流。
  - `requested > slots` → 截断并记 `degradedReason=not_enough_audio_slots`。
- 执行器：上传音频 → 依次填 audio 槽的 `nodeId/fieldName`；执行器二次守卫（无槽/槽不足都返回 VALIDATION）。
- 批量：`batchService` 通过 `audioRefs` 依赖（050 分配器）为每段自动带上 clips。
- role 互斥：H3 带音频时首帧图应走 reference_image，本卡只保证“音频槽存在才注入”，role 互斥由工作流档案/用户确认。

## 3. 验收标准（DoD）

- [x] 音频槽可被探测并计数
- [x] 有槽：上传并按槽位注入 nodeInfo
- [x] 无槽：入队显式阻断（VALIDATION）
- [x] 槽不足：截断并记录降级原因
- [x] 批量自动带分配结果
- [x] 2 个执行器测试 + 入队阻断测试；check/build/smoke 通过
- [x] 真机验证：9 图 + prompt 提交成功（任务 2117811707312295937，237s / 174 coins / mp4）
- [x] 音频注入真机成功：音频版工作流（LoadAudio→ref_audios）任务 2117818428185333762，225s/165 coins/2.72MB
- [!] 用户原 9 图工作流缺 LoadAudio，需导入改造版 `h3-1pass-9img-audio.json` 后在 RunningHub 保存

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-04 09:45 | `audioRefs` 贯穿 enqueue/runQueue/executor | check 绿 |
| 2026-11-04 09:46 | 无槽阻断 + 槽不足截断 | 测试通过 |
| 2026-11-04 09:47 | 执行器音频上传注入 + 2 测试 | 通过 |

## 5. 会话摘要

音频注入链路打通到“可配置档案”层：有槽就填、无槽就拦。真实 H3 工作流 JSON 到手后，只需导入档案并体检，不需要再改代码。
