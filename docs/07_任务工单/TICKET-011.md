# TICKET-011：文档类型判定 + 结构化抽取

- 所属模块：M2 剧本解析
- 里程碑：M1 ｜ 优先级：P0 ｜ 预算：M
- 依赖：009、010
- 状态：✅ Done（2026-11-03；真实 LLM 调用待用户配 Key 验证）

## 1. 目标

用 LLM 把导入的剧本抽成结构化数据：文档类型、人物表、场景表、逐条台词与建议校验项；结果落库并写 `剧本/结构化.json`。

## 2. 技术方案要点

- Prompt：system 固定 JSON schema，user 传场景清单（单场 ≤3000 字、总 ≤14k 字符，控成本）。
- 解析：`completeJson(req, parseExtraction)`，zod 严格校验，非法即 `PROVIDER_ERROR`。
- 合并：`structured.extraction` 写回 DB + `剧本/结构化.json`，并提交 `[②剧本] 结构化: …`。
- 无 Key：返回 `AUTH`“未配置 OpenAI Key”，提示去设置页。
- 跳过校验：suggestions 只展示，不阻塞（用户不点“结构化抽取”也可继续用原稿）。

## 3. 验收标准（DoD）

- [x] 判定 `prose/shotlist/mixed`
- [x] 抽出角色（含别名）、场景、逐条台词（id/sceneIndex/speaker/text/kind）
- [x] 建议校验 3–6 条，仅展示不阻塞
- [x] 结果写回 DB 与 `剧本/结构化.json`，可重读
- [x] 无 Key → `AUTH`；LLM 错误原样上抛；JSON 非法 → `PROVIDER_ERROR`
- [x] mock LLM 测试覆盖成功/失败；`pnpm run check` 通过
- [!] 真实供应商调用未跑（缺 Key）；`DC_LLM_BASE_URL/model` 已可配

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 18:50 | `scriptStructure`、service.extract、IPC、UI、测试 | check 绿；build 通过；smoke PASS |
| 2026-11-03 18:51 | 修复“只有 DB 变更导致 git 无可提交” | `commitAll` 空变更自动跳过；结构化写文件 |

## 5. 会话摘要

抽取链路打通：LLM → zod → 合并 → 文件+DB → 提交。UI 有“结构化抽取”按钮、角色/场景/台词/建议四块。真实调用只差 Key；无 Key 有明确提示。
