# TICKET-010：LLMProvider 适配器 + JSON 结构化调用

- 所属模块：底座 / M2 剧本前置
- 里程碑：M1 ｜ 优先级：P0 ｜ 预算：M
- 依赖：002
- 状态：✅ Done（2026-11-03）

## 1. 目标

提供一个 OpenAI 兼容的 LLM 适配器，支持 JSON 模式与结构化解析，供 011 的剧本抽取与后续改词使用；所有失败必须转 `Result/AppError`。

## 2. 范围内 / 范围外

- 范围内：HTTP 调用、超时、错误映射（401/403/429/5xx）、可重试判定与指数退避、JSON 提取与解析、mock 测试。
- 范围外：具体供应商 SDK、流式输出、token 计费统计（后续按需）。

## 3. 技术方案要点

- 不引 SDK：`POST {baseUrl}/chat/completions`，`response_format: json_object` 走 JSON 模式。
- 超时：AbortController（默认 60s）。
- 错误映射：401/403→`AUTH`；429→`RATE_LIMIT`(retryable)；5xx→`PROVIDER_ERROR`(retryable)；网络/超时→`TIMEOUT`(retryable)。
- 重试：仅 retryable，默认 2 次，500ms 起指数退避（测试设 0 延迟）。
- JSON：先剥 ```json 围栏，再取首 `{`/`[` 到末闭合，`JSON.parse` 后交给调用方 zod 校验；失败→`PROVIDER_ERROR`（不静默）。

## 4. 验收标准（DoD）

- [x] 正常返回内容；请求体含 model/messages/response_format
- [x] 401→`AUTH`、429→`RATE_LIMIT` 且 retryable
- [x] 超时/网络错误→`TIMEOUT` 且 retryable
- [x] 从 ```json 围栏与夹杂文本中提取 JSON
- [x] JSON 非法→`PROVIDER_ERROR`，不抛异常
- [x] 全部用 mock fetch，无真实网络
- [x] `pnpm run check` 通过（51 测试）

## 5. 实现记录

| 时间 | 改动 | 验证结果 |
|---|---|---|
| 2026-11-03 18:48 | `packages/adapters/src/llm/openai.ts` + 6 单测；adapters 加 contracts 依赖 | 51 测试通过；build 通过 |

## 6. 会话摘要

OpenAI 兼容适配器落地：超时、错误映射、仅 retryable 重试、JSON 围栏提取；`completeJson(req, parse)` 直接给 011 用。没有引入 SDK 或新运行时依赖。
