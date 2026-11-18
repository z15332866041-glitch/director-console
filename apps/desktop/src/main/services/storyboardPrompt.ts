import { z } from 'zod'
import { StoryboardDraftSchema, appError } from '@dc/contracts'
import type { LlmRequest, ScriptExtraction, StoryboardDraft } from '@dc/contracts'

export const STORYBOARD_SYSTEM = `你是短剧分镜师。只输出 JSON：
{"shots":[{"sceneIndex":number,"size":string,"camera":string,"visual":string,"line":string?,"speaker":string?,"kind":"dialogue"|"vo"|"inner"|"action"?,"sound":string?,"durSec":number}],"notes":string[]}
规则：
- 按剧本顺序拆镜，一镜只做一件事；景别/机位用中文大白话，不要写场景光线（交给参考图）。
- visual 只写「人物面部与视线」加该镜一个主要动作，动作写完就收；画面重心始终在脸。不逐项罗列重心、脚步、脚跟、手指、手腕、肩线、髋部等身体细部，不写多部位并列的动作工序，越近的景别越只写脸与视线。实测：堆这些细部会把视频模型的构图重心拉到下半身，近景/中景会把头顶裁出画。
- sceneIndex 从 1 开始，对应输入 scenes 数组里的场景序号（第一个场景 = 1）；每个镜头都必须填当前所在场景，跨场景时按顺序切换，不得留空或用剧本场次号。
- 对白逐句保留说话人，并照抄抽取结果里的 kind：
  · dialogue 对白＝画面角色开口说话（口型要对上）；
  · vo 旁白＝局外人介绍叙述，画面里所有人物都不开口，speaker 写「旁白」；
  · inner 心声＝画面中某角色的内心活动，这个人嘴不动、不开口，speaker 写该角色本人；
  · action 动作描写不是台词，不要写进 line。
- 三分类判不准时看语义：开口说出来的对话给 dialogue；对观众讲的叙述给 vo；只在心里想的给 inner。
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
          scenes: extraction.scenes.map((scene, index) => ({ sceneIndex: index + 1, name: scene.name, timeOfDay: scene.timeOfDay })),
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

/* ---------- 文戏 / 武戏评估（分镜生成完成后一次性判定所有段） ---------- */

export const GENRE_EVAL_SYSTEM = `你是短剧分镜的剧情类型标注员。只输出 JSON：
{"genres":[{"no":number,"genre":"action"|"drama"}]}
规则：
- 有打斗、追逐、推搡、武器、明显身体冲突 → action（武戏）；
- 其余（对话、情绪、日常动作、走路、拥抱等非冲突接触）→ drama（文戏）；
- 拿不准一律写 drama；每个段号都必须给出一条，no 用段落号。`

export const GenreEvalSchema = z.object({
  genres: z
    .array(
      z.object({
        no: z.number().int().positive(),
        genre: z.enum(['drama', 'action'])
      })
    )
    .default([])
})

export type GenreEval = z.infer<typeof GenreEvalSchema>

export interface GenreEvalSegment {
  no: number
  scene?: string | null
  shots: { visual: string; speaker?: string | null; line?: string | null }[]
}

export function buildGenreEvalRequest(segments: GenreEvalSegment[]): LlmRequest {
  return {
    system: GENRE_EVAL_SYSTEM,
    temperature: 0,
    messages: [
      {
        role: 'user',
        content: `请判定以下段落的剧情类型（文戏 drama / 武戏 action）：\n${JSON.stringify(
          segments.map((s) => ({
            no: s.no,
            scene: s.scene ?? null,
            shots: s.shots.map((shot) => ({ visual: shot.visual, speaker: shot.speaker ?? null, line: shot.line ?? null }))
          }))
        )}`
      }
    ]
  }
}

export function parseGenreEval(value: unknown): GenreEval {
  try {
    return GenreEvalSchema.parse(value)
  } catch (e) {
    throw appError('validate', 'VALIDATION', `剧情类型结果不符合 schema：${e instanceof Error ? e.message : String(e)}`)
  }
}
