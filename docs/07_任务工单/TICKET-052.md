# TICKET-052：Seedance 音频参考接入（2.0 ≤3/15s；2.5 ≤10/30s）

- 所属模块：M5 音色
- 里程碑：M5 ｜ 优先级：P1 ｜ 预算：M
- 依赖：050、031
- 状态：✅ Done（2026-11-04；真实 Seedance 未联调）

## 1. 目标

按目标模型参数化参考音频上限，并在不合法时给出明确原因：
- Seedance 2.0：≤3 条、合计 ≤15s、**不能仅音频**（必须带图/视频）
- Seedance 2.5：≤10 条、合计 ≤30s、可仅音频

## 2. 技术方案要点

- core 新增 `AUDIO_LIMITS`（h3 / seedance-2.0 / seedance-2.5）与 `validateAudioPlan`。
- `allocateAudioRefs` 接收上限参数；`audioAssignService` 按 target 计算，返回 `limits/valid/problem`。
- UI 音色页新增模型下拉（H3 / Seedance 2.0 / 2.5），分配表增加「校验」列。
- 校验口径：条数、合计秒数、2.0 仅音频禁止；`hasVisualRef` 当前按“有参考图”假定为 true。

## 3. 验收标准（DoD）

- [x] 三套上限参数化
- [x] 2.0 仅音频被拒
- [x] 2.5 允许 10 条 / 30s
- [x] 超限/不合法在 UI 显式显示原因
- [x] core 3 测试 + 服务 1 测试；check/build/smoke 通过
- [!] 真实 Seedance 工作流未联调（缺 workflowId/JSON）

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-04 09:48 | `AUDIO_LIMITS`/`validateAudioPlan` + 3 测试 | core 47 测试通过 |
| 2026-11-04 09:49 | 服务按 target 计算、UI 下拉与校验列 | check/build/smoke 通过 |

## 5. 会话摘要

音频上限从硬编码变为按模型参数化；2.0 的“不能仅音频”规则显式提示。真实 Seedance 接入等 workflow 档案。
