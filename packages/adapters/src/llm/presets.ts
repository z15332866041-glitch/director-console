import type { ProviderId } from '@dc/contracts'

export interface LlmPreset {
  id: string
  label: string
  provider: ProviderId
  baseUrl: string
  models: string[]
  notes?: string
  headers?: Record<string, string>
}

/**
 * OpenAI 兼容网关预设。baseUrl 只写到 /v1 或 /v3 一级，适配器会拼 /chat/completions。
 * 模型名为示例，实际以供应商控制台为准。
 */
export const LLM_PRESETS: LlmPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI 官方',
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'o4-mini']
  },
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    provider: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner']
  },
  {
    id: 'moonshot',
    label: 'Moonshot / Kimi',
    provider: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k', 'moonshot-v1-128k']
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    provider: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-plus', 'glm-4-air', 'glm-4-flash']
  },
  {
    id: 'qwen',
    label: '阿里云百炼 / Qwen',
    provider: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-max', 'qwen-turbo']
  },
  {
    id: 'ark',
    label: '火山方舟 / 豆包',
    provider: 'openai',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    models: ['doubao-seed-1-6-250615', 'doubao-pro-32k'],
    notes: '模型名通常要填方舟控制台里的接入点 ID 或完整模型名'
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    provider: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct']
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    provider: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: ['deepseek/deepseek-chat', 'anthropic/claude-sonnet-4'],
    headers: { 'HTTP-Referer': 'https://director-console.local', 'X-Title': 'Director Console' },
    notes: 'Referer/Title 可选但建议保留；模型名用 OpenRouter 的 vendor/model 格式'
  },
  {
    id: 'agnes',
    label: 'Agnes（用户已配）',
    provider: 'agnes',
    baseUrl: 'https://api.agnes-ai.cn/v1',
    models: [],
    notes: '模型名以 Agnes 控制台为准'
  },
  {
    id: 'opencode-go',
    label: 'opencode go 订阅（OpenAI 家族）',
    provider: 'openai',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    models: ['deepseek-v4.1-flash', 'glm-5.3-flash', 'kimi-k3', 'minimax-m3.1-flash', 'longcat-2.0'],
    headers: { 'user-agent': 'director-console/1.0' },
    notes:
      'Go 订阅路径带 /go/；鉴权 Bearer + 稳定会话头 x-opencode-session（应用自动发送）。仅 OpenAI Chat 家族模型可用；GPT/Grok 走 Responses、Claude/Qwen/MiniMax M3 走 Anthropic，当前适配器不支持。DeepSeek 需在 Console › Settings › Privacy 把 Regions 设为 Global。免费模型在中国区不可用。'
  },
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    provider: 'openai',
    baseUrl: '',
    models: []
  }
]

export function findPreset(id: string): LlmPreset | undefined {
  return LLM_PRESETS.find((p) => p.id === id)
}
