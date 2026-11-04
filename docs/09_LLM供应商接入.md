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
| Agnes | `https://api.agnes-ai.cn/v1` | 以控制台为准 | 用户已配 |
| opencode go | 按订阅文档 | deepseek-v4.1-flash | **需要额外请求头** |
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

## 3. opencode go 这类订阅网关

特点：模型是 `deepseek-v4.1-flash` 这类自有命名，且**鉴权/路由依赖特定请求头**。

接入步骤：

1. baseUrl：填订阅文档给的地址（通常到 `/v1`）
2. model：`deepseek-v4.1-flash`
3. headers：按订阅文档原样填（键名大小写敏感）；如果文档要求把 Key 放某个头（如 `x-api-key`），**Key 仍建议只填在请求头里，不要同时依赖 Bearer**
4. 保存后跑一次抽取，看错误码：
   - `AUTH` → Key 或鉴权头不对
   - `PROVIDER_ERROR` 带 msg → 模型名或路径不对
   - `TIMEOUT` → 网络/代理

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
