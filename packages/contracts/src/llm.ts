import type { Result } from './result'

export interface ChatMsg {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export interface LlmRequest {
  system?: string
  messages: ChatMsg[]
  jsonSchema?: Record<string, unknown>
  temperature?: number
}

export interface LlmProvider {
  id: string
  complete(req: LlmRequest): Promise<Result<string>>
}
