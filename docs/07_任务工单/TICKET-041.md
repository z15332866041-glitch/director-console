# TICKET-041：人脸一致性

- 所属模块：M4 质检
- 里程碑：M5 ｜ 优先级：P1 ｜ 预算：M
- 依赖：038、023
- 状态：✅ Done（2026-11-03；真实 InsightFace 待模型）

## 1. 目标

用 embedding 相似度检测跨段“换脸”风险：低于阈值报可疑、低置信度抽帧复核、无参考角色提示；只提示不阻断。

## 2. 技术方案要点

- 纯函数 `checkFaceConsistency`：余弦相似度，阈值 0.45；置信度 <0.5 记 info。
- 结果分级：`FACE_DRIFT`（warn）、`LOW_CONFIDENCE`（info）、`UNKNOWN_CHARACTER`（warn）。
- 服务：接受 `{references, samples}` JSON，写 `质检/人脸一致性.json` 并提交。
- UI：生成页粘贴 JSON → 检查 → 可疑段数/前 5 条。

## 3. 验收标准（DoD）

- [x] 余弦相似度正确（同向 1、正交 0）
- [x] 换脸风险按阈值标记
- [x] 低置信度标 info、未知角色标 warn
- [x] 报告落盘并提交
- [x] core 4 测试 + 服务 1 测试；check/build/smoke 通过
- [!] 真实 InsightFace 未接入（模型/依赖未装）；当前由用户/后续 sidecar 提供 embedding

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 20:14 | `faceConsistency` + 4 测试 | core 40 测试通过 |
| 2026-11-03 20:15 | `qcService.faceCheck` + 1 测试；IPC/UI | check/build/smoke 通过 |

## 5. 会话摘要

人脸一致性判定完成：阈值/置信度/未知角色三类；报告与 UI 可用。真实 embedding 由 047 或 sidecar 提供，当前为环境阻塞。
