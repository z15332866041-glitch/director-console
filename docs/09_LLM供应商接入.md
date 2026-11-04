# LLM 供应商接入

> 适用：导演台内置 Agent（剧本抽取、分镜、改写）。所有预设都是 **OpenAI 兼容** 网关。
> 模型名是示例，实际以供应商控制台为准；baseUrl 只写到 `/v1` 或 `/v3` 一级，适配器自动拼 `/chat/completions`。

## 1. 已内置预设（设置 → Agent 模型）

| 预设 | baseUrl | 示例模型 | 说明 |
|---|---|---|---|
| OpenAI 官方 | `https://api.openai.com/v1` | gpt-4o-mini / gpt-4o / o4-mini | Bearer |
| DeepSeek 官方 | `https://api.deepseek.com/v1` | deepseek-chat / deepseek-reasoner | Bearer |
| Moonshot / Kimi | `https://api.moonshot.cn/v1` | moonshot-v1-8k/32k/128k | Bearer |
| 智谱 GLM | `https://open.bigmodel.cn/api/paas/v4` | glm-4-plus / glm-4-air / glm-4-flash | Bearer |
| 阿里云百炼 / Qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1` | qwen-plus / qwen-max | 兼容模式 |
| 火山方舟 / 豆包 | `https://ark.cn-beijing.volces.com/api/v3` | doubao-seed-1-6-250615 | 模型名常需接入点 ID |
| 硅基流动 | `https://api.siliconflow.cn/v1` | deepseek-ai/DeepSeek-V3 | Bearer |
| OpenRouter | `https://openrouter.ai/api/v1` | deepseek/deepseek-chat | 建议带 HTTP-Referer / X-Title |
| Agnes | `https://apihub.agnes-ai.com/v1` | `agnes-image-2.1-flash`（生图） | Bearer；**正确域名是 apihub.agnes-ai.com**，api.agnes-ai.cn 会 401 |
| opencode go | `https://opencode.ai/inference/go/openai/v1` | deepseek-v4.1-flash / glm-5.3-flash / kimi-k3 | Bearer + `x-opencode-session`（自动）+ 非通用 UA |
| 自定义 | 自填 | 自填 | 任意 OpenAI 兼容网关 |

## 2. 填在哪里

设置 → **Agent 模型（LLM）**：

1. 选预设（自动填 baseUrl / 示例模型 / 推荐请求头）
2. Key 填在下方 **供应商密钥** 里对应的一项（`openai` / `agnes` / `runninghub`…）
3. 额外请求头用 JSON 填，例如：
   ```json
   { "x-api-key": "xxx", "x-opencode-go": "v1" }
   ```
   请求头用 DPAPI 加密存本地，不写日志。
4. 保存后到「剧本」页点「结构化抽取」验证。

## 3. opencode go 订阅（已按官方文档校准）

官方文档：https://opencode.ai/v2/docs/console/api/

| 项 | 值 |
|---|---|
| baseUrl（Go 订阅，OpenAI 家族） | `https://opencode.ai/inference/go/openai/v1` |
| 鉴权 | `Authorization: Bearer oc_sk_...` |
| 必需请求头 | `x-opencode-session: <稳定会话 ID>`（应用自动发）+ 非通用 `User-Agent`（应用自动发 `director-console/1.0`） |
| 模型家族 | 每个模型只属于一个 API 家族：open 模型走 Chat Completions；GPT 走 Responses；Claude/Qwen 走 Anthropic；Gemini 走 generateContent |
| 当前可用 | `deepseek-v4.1-flash`、`kimi-k3`、`glm-5.3`、`minimax-m3` 等 open 模型 |
| 当前不可用 | GPT（Responses）、Claude/Qwen（Anthropic）、Gemini（需各自适配器） |
| 免费模型 | 在 OpenCode 客户端外会 403；请用付费模型或 Go 订阅额度 |

接入步骤：

1. 预设选「opencode go 订阅（OpenAI 家族）」
2. baseUrl 保持 `https://opencode.ai/inference/go/openai/v1`
3. model 填 `deepseek-v4.1-flash`
4. 供应商密钥里选 `OpenAI`，填 `oc_sk_...`
5. 额外请求头留空 `{}`（会话头与 UA 由应用自动加）
6. Console › Settings › Privacy 把 DeepSeek 的 Regions 设为 Global，否则请求会被地区策略拦
6. 保存后跑一次抽取；失败看错误码（`AUTH` / `PROVIDER_ERROR` / `TIMEOUT`）

## 4. 未支持（需要专用适配器）

| 供应商 | 原因 |
|---|---|
| Anthropic Claude | `/v1/messages` 协议，`x-api-key` + `anthropic-version`，与 OpenAI 不兼容 |
| Google Gemini | `generateContent` 协议，Key 走 query/header，与 OpenAI 不兼容 |

这两家要做单独适配器，当前未实现；不要用“自定义 OpenAI 兼容”硬填。

## 5. 安全

- Key 走设置页 → safeStorage 密文；请求头也加密。
- 日志与导出包会脱敏（`sanitizeForExport`）。
- 不要把 Key 贴进聊天或提交到 Git。
