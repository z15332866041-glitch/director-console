import { z } from 'zod'
import {
  DEFAULT_EPISODE_DURATION_PRESET,
  EPISODE_DURATION_PRESET_SPECS,
  appError,
  episodeDurationPresetOrDefault
} from '@dc/contracts'
import type { EpisodeDurationPreset, LlmRequest } from '@dc/contracts'

const MAX_SPLIT_RAW_CHARS = 24000

export const AutoSplitEpisodeSchema = z.object({
  no: z.number().int().positive(),
  title: z.string().min(1),
  summary: z.string().optional(),
  hook: z.string().optional(),
  text: z.string().min(1)
})

export const AutoSplitResultSchema = z.object({
  episodes: z.array(AutoSplitEpisodeSchema).min(1),
  notes: z.array(z.string()).default([])
})

export type AutoSplitEpisode = z.infer<typeof AutoSplitEpisodeSchema>
export type AutoSplitResult = z.infer<typeof AutoSplitResultSchema>

export const AUTO_SPLIT_SYSTEM = `你是资深爆款短剧总编剧与剪辑统筹。只输出一个 JSON 对象，不要解释、不要 Markdown。
输出结构：
{
  "episodes": [
    {
      "no": number,
      "title": string,
      "summary": string,
      "hook": string,
      "text": string
    }
  ],
  "notes": string[]
}

【核心使命：一边精炼去水，一边按冲突钩子分集（绝不为废画面浪费视频生成算力）】
1. 保核心灵魂、砍无用废戏：
   - 必须完整保留原剧本想表达的核心立意、人物关系、主线冲突升级与关键反转；
   - 果断删减无冲突寒暄、重复铺垫、过度解释性独白、无信息量过渡与水戏，确保拆出来的每一集、每一场都有高能冲突与画面价值，绝不把废戏带到视频生成阶段浪费算力。
2. 只保留核心内心戏（化“想”为“演”）：
   - 原文里的大量内心独白、心理描写，凡是能用眼神、微表情、动作、关键道具或对手戏台词外化的，一律改写成简短可见动作描写，不要写成站桩内心戏；
   - 仅保留极少数制造强烈反差、揭露隐情或引爆反转的**核心内心金句**，用「角色（心声）：…」标注，每集最多 1–2 句、每句 ≤15 字，严禁连续多句单人站桩内心戏。
3. 短剧钩子结构与分集卡点：
   - 当原剧本高能内容明显超过单集目标时长时，合理拆分成多集（no 从 1 起连续递增），不要把 2–3 集的好剧情硬塞成 1 集 PPT，也不要为了凑集数强行注水；
   - 每集开头前几行必须直接切入冲突/悬念/爆点，严禁慢热背景介绍；
   - 每集结尾必须卡在强冲突、反转、危机或对峙最高点（cliffhanger 钩子），让人立刻想点下一集。
4. 每集 text 格式规范（必须能直接进入后续结构化抽取与分镜）：
   - 必须使用清晰的场次标题（如「第1场 场景名（日/夜）」），沿用原剧本的核心角色名与场景名，不编造不存在的主线人物；
   - 对白使用「角色名：台词」格式，心声使用「角色名（心声）：台词」，旁白仅在必要转场时使用「旁白：…」，动作描写简洁有力、以画面可见动作为主。
5. title 写「第N集 简短抓人的集标题」；summary 用一句话写本集核心冲突；hook 写本集结尾留下的钩子；notes 写 2–5 条总体删减与分集说明（说明拆了几集、删去了哪些拖沓段落/内心戏、如何保住原剧核心灵魂）。`

function durationSplitDirective(preset: EpisodeDurationPreset): string {
  const spec = EPISODE_DURATION_PRESET_SPECS[preset]
  if (preset === '60s') {
    return `【单集目标时长：${spec.label}（成片约 ${spec.minSec}–${spec.maxSec} 秒）】
- 每集精炼后的有效对白控制在 ${spec.dialogueCharHint}，每集正文总字数（含场次与简短动作）建议控制在 300–550 字，确保一集就能拍出极快节奏、零废镜的 60 秒爆款短剧。
- 2000 字左右的常规剧本，通常先去水提纯再按冲突钩子拆成 2–4 集最为合适（以实际有效冲突密度为准，宁精勿水）。`
  }
  if (preset === '120_180s') {
    return `【单集目标时长：${spec.label}（成片约 ${spec.minSec}–${spec.maxSec} 秒）】
- 每集精炼后的有效对白控制在 ${spec.dialogueCharHint}，每集正文总字数（含场次与简短动作）建议控制在 700–1200 字，确保起承转合紧凑有力、无站桩废戏。
- 若原剧本精炼后恰好在 2–3 分钟内即可高能演完，可输出 1 集精炼版；若有效高能内容明显放不下，则按冲突升级与悬念卡点拆成多集。`
  }
  return `【单集目标时长：${spec.label}】
- 不按固定秒数硬切，按「自然大冲突单元 + 强悬念卡点」决定是否拆集，但同样必须大刀阔斧精炼去水、只保留核心内心戏，保证每场戏紧凑抓人、不浪费视频生成算力。`
}

export function buildEpisodeSplitRequest(
  rawText: string,
  durationPreset: EpisodeDurationPreset = DEFAULT_EPISODE_DURATION_PRESET
): LlmRequest {
  const resolved = episodeDurationPresetOrDefault(durationPreset)
  const trimmed = rawText.trim()
  const truncated = trimmed.length > MAX_SPLIT_RAW_CHARS
  const body = truncated ? `${trimmed.slice(0, MAX_SPLIT_RAW_CHARS)}\n…（原文过长，后续略）` : trimmed
  return {
    system: `${AUTO_SPLIT_SYSTEM}\n\n${durationSplitDirective(resolved)}`,
    temperature: 0.3,
    messages: [
      {
        role: 'user',
        content: `请按「${EPISODE_DURATION_PRESET_SPECS[resolved].label}」对以下原剧本进行短剧级精炼去水与智能分集（原文共 ${trimmed.length} 字${
          truncated ? '，已截断前 24000 字' : ''
        }）：\n\n${body}`
      }
    ]
  }
}

export function parseEpisodeSplitResult(value: unknown): AutoSplitResult {
  try {
    const parsed = AutoSplitResultSchema.parse(value)
    const episodes = parsed.episodes.map((ep, index) => {
      const no = index + 1
      const title = ep.title.trim() || `第 ${no} 集`
      const text = ep.text.trim()
      if (!text) throw new Error(`第 ${no} 集正文为空`)
      return {
        no,
        title,
        ...(ep.summary?.trim() ? { summary: ep.summary.trim() } : {}),
        ...(ep.hook?.trim() ? { hook: ep.hook.trim() } : {}),
        text
      }
    })
    return { episodes, notes: parsed.notes.map((n) => n.trim()).filter(Boolean) }
  } catch (e) {
    throw appError('validate', 'VALIDATION', `智能分集结果不符合 schema：${e instanceof Error ? e.message : String(e)}`)
  }
}
