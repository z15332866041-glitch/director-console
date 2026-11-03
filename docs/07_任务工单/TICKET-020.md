# TICKET-020：提示词差异 + AI 改写

- 所属模块：M2 提示词
- 里程碑：M3 ｜ 优先级：P1 ｜ 预算：S
- 依赖：019
- 状态：✅ Done（2026-11-03；真实 LLM 待 Key）

## 1. 目标

能比较相邻两版提示词，并按自然语言指令让 LLM 改写；改写结果作为新 rev，不覆盖历史。

## 2. 技术方案要点

- `packages/core/src/diff.ts`：行级 LCS diff，输出 same/add/del。
- `prompt.diff`：取该段最近两版 rev，返回 `{fromRev,toRev,lines}`；不足两版报 `VALIDATION`。
- `prompt.rewrite`：取最新 rev → LLM `complete`（保持结构、不解释）→ 插入 `created_by='ai'` 的新 rev → 写文件 → 提交。
- UI：每段“对比上一版”与“改写指令 + AI 改写”。

## 3. 验收标准（DoD）

- [x] 相邻版本行级 diff 正确（新增/删除/不变）
- [x] 不足两版时给出可读错误
- [x] 改写生成新 rev，历史保留；空指令报错
- [x] 改写失败（无 Key/网络）原样上抛
- [x] UI 可查看 diff、提交改写
- [x] core 3 单测 + service 2 测试；check/build/smoke 通过
- [!] 真实 LLM 改写质量待 Key

## 4. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 19:17 | `diff.ts` + 3 单测；`diff/rewrite` + 2 测试 | core 21 测试；服务 7 测试通过 |
| 2026-11-03 19:18 | prompt IPC、UI diff/改写 | check/build/smoke 通过 |

## 5. 会话摘要

提示词可对比相邻 rev 并 AI 改写；改写进入 rev 历史，文件镜像最新版。真实改写效果待配 Key 验收。
