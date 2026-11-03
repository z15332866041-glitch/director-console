import { StoryboardDraftSchema, appError } from '@dc/contracts'
import type { LlmRequest, ScriptExtraction, StoryboardDraft } from '@dc/contracts'

export const STORYBOARD_SYSTEM = `你是短剧分镜师。只输出 JSON：
{"shots":[{"sceneIndex":number,"size":string,"camera":string,"visual":string,"line":string?,"speaker":string?,"sound":string?,"durSec":number}],"notes":string[]}
规则：
- 按剧本顺序拆镜，一镜只做一件事；景别/机位用中文大白话，不要写场景光线（交给参考图）。
- 对白逐句保留说话人；旁白标画外。
- 单镜 1–14 秒；不要为了凑时长压缩镜头；总时长按台词与动作自然给。
- notes 写 2–5 条分镜阶段需要人工确认的点。`

export function buildStoryboardRequest(extraction: ScriptExtraction, hint?: string): LlmRequest {
  return {
    system: STORYBOARD_SYSTEM,
    temperature: 0.2,
    messages: [
      {
        role: 'user',
        content: `请根据以下结构化剧本出分镜。${hint ? `约束：${hint}` : ''}\n${JSON.stringify({
          docType: extraction.docType,
          characters: extraction.characters,
          scenes: extraction.scenes,
          dialogue: extraction.dialogue
        })}`
      }
    ]
  }
}

export function parseStoryboard(value: unknown): StoryboardDraft {
  try {
    return StoryboardDraftSchema.parse(value)
  } catch (e) {
    throw appError('validate', 'VALIDATION', `分镜结果不符合 schema：${e instanceof Error ? e.message : String(e)}`)
  }
}
