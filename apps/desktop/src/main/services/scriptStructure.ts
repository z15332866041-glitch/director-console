import { ScriptExtractionSchema, appError } from '@dc/contracts'
import type { LlmRequest } from '@dc/contracts'
import type { ScriptStructured } from '@dc/contracts'

const MAX_CHARS = 14000

export const EXTRACTION_SYSTEM = `你是短剧剧本结构化助手。只输出一个 JSON 对象，不要解释、不要 Markdown。
字段：
{
  "docType": "prose" | "shotlist" | "mixed",
  "characters": [{"name": string, "aliases": string[], "appearance": string?, "voice": string?, "notes": string?}],
  "scenes": [{"name": string, "era": string?, "light": string?, "mood": string?}],
  "dialogue": [{"id": string, "sceneIndex": number, "speaker": string, "text": string, "kind": "dialogue"|"vo"|"action"}],
  "suggestions": string[]
}
规则：台词逐条抽取，保留说话人；无法确定说话人写“未知”；场景名尽量用剧本里的叫法；suggestions 给出 3–6 条需要人工确认的校验项（如台词条数、场景缺素材、角色别名）。
不要编造不存在的角色或台词。`

export function buildExtractionRequest(structured: ScriptStructured): LlmRequest {
  const scenes = structured.scenes.map((s) => ({
    index: s.index,
    title: s.title,
    text: s.text.length > 3000 ? `${s.text.slice(0, 3000)}…` : s.text
  }))
  let payload = JSON.stringify({ scenes })
  if (payload.length > MAX_CHARS) payload = payload.slice(0, MAX_CHARS)
  return {
    system: EXTRACTION_SYSTEM,
    temperature: 0.1,
    messages: [{ role: 'user', content: `请结构化以下剧本：\n${payload}` }]
  }
}

export function parseExtraction(value: unknown): ReturnType<typeof ScriptExtractionSchema.parse> {
  try {
    return ScriptExtractionSchema.parse(value)
  } catch (e) {
    throw appError('validate', 'VALIDATION', `抽取结果不符合 schema：${e instanceof Error ? e.message : String(e)}`)
  }
}
