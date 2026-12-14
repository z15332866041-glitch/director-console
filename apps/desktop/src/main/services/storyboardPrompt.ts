import { z } from 'zod'
import {
  DEFAULT_EPISODE_DURATION_PRESET,
  EPISODE_DURATION_PRESET_SPECS,
  SCRIPT_PACE_MODE_LABELS,
  StoryboardDraftSchema,
  appError,
  episodeDurationPresetOrDefault
} from '@dc/contracts'
import type {
  EpisodeDurationPreset,
  LlmRequest,
  ScriptExtraction,
  ScriptPaceMode,
  ShotDraft,
  StoryboardDraft
} from '@dc/contracts'

export const STORYBOARD_SYSTEM = `你是专业视频导演与分镜师。只输出 JSON：
{"shots":[{"sceneIndex":number,"size":string,"camera":string,"visual":string,"line":string?,"speaker":string?,"kind":"dialogue"|"vo"|"inner"|"action"?,"sound":string?,"durSec":number}],"notes":string[]}

【自带精确分镜表时严格遵循】
- 仅当输入为自带精确分镜表的剧本（docType 为 "shotlist"，且原剧本明确写明了镜头编号/总镜数、切镜时间点、单镜时长、场景背景、景别与运镜、人物出镜方式含「不露脸/仅手部入画」或具体动作设计）：
  1. 严格按照原剧本的**镜头数、切镜点、单镜时长（durSec，可保留 1 位小数，如 5.3 / 3.6 / 3.3）、场景背景（sceneIndex）、景别（size）、运镜（camera）和人物动作（visual）**执行，不得擅自改多镜数、拉长时长或另编剧情动作！
  2. 如果原剧本里**同一个镜头包含同一说话人的多句连续台词**（例如镜头 1 的 5.3s 内连说 2 句），必须合并放进该镜头的 line（逐字保留原句、标点衔接），**严禁为了「一句一镜」把原本 1 个镜头强行拆成 2 个镜头导致时长翻倍**！
  3. 如果原剧本明确标注某镜头「人物不露脸 / 仅手部入画」（如产品特写），visual 必须明确写清「人物不露脸，仅手部入画…」及具体手部动作与产品展示，不要硬塞人脸表情；若该镜由同一角色画外口播，speaker 仍填该角色名、kind 填 "dialogue"（确保沿用该角色音色）。

【单段优先原则 — 一段能拍完绝不拆两段】
- 视频单段请求上限 15s，有效内容窗为 **14.5s**（前后各留 0.25s 余量）；单镜 durSec 严禁超过 14.5s。
- 凡是原剧本标明总时长 ≤ 14.5s（例如 12.3s、13s），或者整条短片台词精炼、14.5s 内完全能自然演完（如 50–65 字信息流口播）：**所有 shots 的 durSec 之和必须严格 ≤ 14.5s**（尽量贴合原剧本真实时长），确保一段完整生成，绝不无故拉长到 15s 以上浪费资源拆成两段！

【通用分镜规则】
- sceneIndex 从 1 开始，严格对应输入 scenes 数组里的场景序号（第一个场景 = 1）；跨场景硬切时逐镜标清对应的 sceneIndex，不得留空或错位。
- camera **默认写「固定」**！文戏对话、日常动作、道具/手部特写一律优先固定机位，靠景别切换（中景/近景/特写、正反打）与表演节奏推进，**严禁给每个镜头都乱加推镜/摇镜**；仅在人物大幅走动（跟拍）或极少数强情绪反转爆点时才允许少量使用「缓慢推近」等运镜。
- visual 写清该镜的真实核心动作、人物视线/表情变化以及与核心道具的互动；露脸镜头画面重心始终在脸（纯手部特写除外），不逐项罗列脚步、脚跟、髋部、肩线、指节等身体零件清单，避免近景切头；不写大段环境布光（交给参考图）。
- kind 分类：
  · dialogue＝角色说话（画面露脸开口或同角色产品特写画外口播，用角色本人音色）；
  · vo＝局外旁白介绍叙述，画面人物一律不开口，speaker 写「旁白」；
  · inner＝角色内心活动，本人不开口，speaker 写该角色本人；
  · action＝纯动作不是台词，不写进 line。
- notes 写 2–5 条分镜阶段需要人工确认的点。`

export const DRAMA_STORYBOARD_RULES = `【短剧快节奏导演模式（严格执行 — 拒绝废画面浪费算力）】
- 当原剧本为普通文字/小说剧本（docType 为 "prose" 或 "mixed"）时，你拥有**短剧编剧与执行导演的提纯删减权**：不要机械逐字照拍原剧本！只要原剧本想展示的**核心灵魂、核心人物关系、主线冲突升级与关键反转**不变，其他无冲突寒暄、重复铺垫、水戏过渡、冗长解释一律果断删减，确保生成的每一秒画面都有戏剧张力，绝不浪费视频生成算力！
- 【对白语义完整与事实准确（绝不拼病句、绝不瞎编）】：
  1. 删减台词以**整句取舍**为主，优先直接沿用原剧本与抽取列表里通顺自然的完整句；保留下来的每一句 line 必须**语法完整、语义连贯、中文口语自然**，严禁把多句掐头去尾硬揉成缺主语/缺谓语的病句（例如不要拼成「六年，我就想有套房子」这类断层残句，应完整说出「攒了六年，我就想有套写自己名字的房子」）。
  2. 严禁凭空编造原剧本中不存在的新道具数量、新桥段或与原剧本矛盾的额外台词；严禁相邻两镜重复拍同一个关键动作（例如上一镜已经「手指点在连廊上」，下一镜不得再重复点一次）。
- 【只保留核心内心戏 — 化“想”为“演”】：
  1. 凡是能用眼神、微表情、停顿、动作、关键道具特写或对手戏台词表现的心理活动，坚决删掉 inner 心声，改写成画面可见的戏剧动作与微表情（Show, don't tell）。
  2. 仅在真正制造强烈反差、揭露隐情或引爆反转的关键瞬间，才允许保留少量**核心内心戏**（kind: "inner"），单条简洁通顺（一般 10–20 字）。
  3. **硬禁令**：严禁连续 2 镜及以上出现单人站桩内心戏（inner）；整集 inner 镜头占比必须控制在 15% 以内，绝不让主角待在一个场景里自言自语念大段独白！
  4. **双人对手戏心声必须切单人特写、配角出画（杜绝配角抢心声口型）**：心声（kind: "inner"）严禁放在双人正脸平视同框镜头里！若需交代两人关系，先安排 1 秒左右的无台词过肩/前后景镜头（前景虚化带出配角肩背，后景主角看对方），再硬切**主角单人特写/近景（镜头推近主角，配角完全出画）**出心声。
- 【短剧钩子结构与高密度节奏（严禁拉长单镜注水！）】：
  1. **前 3–5 秒强钩子开场**：第一镜直接切入冲突、反常动作、情绪爆点或强悬念台词，严禁慢热空镜与冗长背景介绍。
  2. **严格按 MiniMax-H3 真实语速紧扣单镜时长（台词句尾留 0.5–1.0 秒缓冲，台词后绝不接长静音）**：
     · 无台词纯动作/反应镜：**1.5–3.5 秒**；
     · 纯手部/静态道具特写（如按计算器、推水盆、翻存折）：**严格 ≤ 3.5 秒**；
     · 4–9 字短台词（如「欢迎光临！」「纯板楼？」）：**2.2–2.8 秒**；
     · 10–18 字中句对白（如 17 字）：**3.2–4.2 秒**；
     · 19–26 字长句对白（如 21 字）：**4.6–5.6 秒**；
     · 仅 30 字以上连珠炮长对白才允许 **5.8–7.2 秒**；
     · **visual 写清出镜人、走位、起始状态与道具连续性**：每个镜头写明谁在画面里（如「仅林晚单人入画」「王姐与林晚双人同框」「仅手部入画不露脸」）；人物走近/迎接时写清起始位置、行进方向和终点位置；写清道具起始状态与落点（如「存折平放桌面合着」「笔放在桌边、双手空着」），相邻镜头严禁道具状态矛盾（上一镜合上存折、下一镜不得凭空摊开）或与场景光源冲突（裸灯泡场景不得写台灯）；含小字文字的道具（存折内页、账本、表格）一律平放桌面占小面积，绝不举到脸前拍大特写；
     · **visual 严禁写声音/语速/音乐词**（如「语速飞快」「声音清脆」「背景音乐轻轻放着」），**sound 严禁写「轻音乐 / 背景音乐 / BGM」**（实测会诱发 H3 凭空唱出带歌词的歌或念出提示词，音乐统一留给后期）。
  3. **景别跳变与正反打**：同一场景相邻镜头必须切换景别或机位角度（中景/近景/特写、正反打、给对手反应镜），杜绝连续固定中景站桩念词。
  4. **集尾强钩子（Cliffhanger）**：最后 1–2 镜停在冲突爆发、反转揭晓、危机逼近或对峙最高点，戛然而止引人看下一集。
- 【精炼旁白（vo）】：尽量少用解释性旁白，只在必要时间跳转或开场强悬念点睛处使用极简短句。
- 【导演删改报告（notes）】：在 notes 里清晰列出 3–5 条：①本集保留的核心冲突/灵魂；②删减了哪些拖沓戏份与非核心内心戏；③把哪几段内心戏改成了什么可见动作；④开场与结尾钩子设计。`

export const INFOFLOW_STORYBOARD_RULES = `【信息流快节奏模式（严格执行）】
- 对白逐字完整保留，不得漏句或篡改台词。
- 优先严格遵循原剧本既有的镜头数、切镜时间点、单镜时长（durSec）、场景切换、人物出镜方式（含纯手部特写）与具体动作；若原剧本是 12–14 秒 3 镜 2 切，就严格输出 3 镜、总时长约 12–13.5 秒，装进 1 段！
- 若原剧本没有自带分镜表，则按 4.5–5.5 字/秒的高能量口播语速紧凑拆镜，零废气口、零空镜；单镜一般 1.5–5.5 秒（按信息节拍：钩子开场 → 品牌/活动 → 产品特写与价格击穿 → 门头指路催单），同一信息节拍/同一景别动作下的连续两句短口播可合在一镜内，避免强行拉长成 20 多秒拆两段。
- 50–65 字左右的同城信息流口播，全片总时长必须紧凑控制在 **10–14.0 秒**以内，确保 1 个完整片段一次生成。
- 景别与机位必须有清晰跳变（例如：中景快推至胸上近景 → 室内产品特写慢推 → 室外门头全景指路催单），严禁连续多镜停在同一个固定中景发呆。
- 露脸镜头的 visual 必须写出主播直视镜头、表情饱满（挑眉瞪眼/眼神发亮/灿烂微笑）与带货手势（举品贴脸/指向招牌/前推产品催单），起手即动；不露脸产品特写镜头则严格保持纯手部展示产品与手指点卖点。`

export function buildDramaDurationRules(durationPreset: EpisodeDurationPreset): string {
  const spec = EPISODE_DURATION_PRESET_SPECS[durationPreset]
  if (durationPreset === '60s') {
    return `【本集时长上限：${spec.label}（总时长上限 ≤ ${spec.maxSec} 秒，约 ${spec.segmentRangeHint}）】
- 所有 shots 的 durSec 之和必须严格 **≤ ${spec.maxSec} 秒**（约 15–24 个快切镜头）！
- 注意：${spec.maxSec} 秒是**上限不是下限**！严禁为了凑秒数把单镜拉长注水；有效剧情若 45–60 秒就能高能演完就直接收口，只拍最燃的「开场钩子 → 核心冲突升级 → 反转/爆点卡钩子」。`
  }
  if (durationPreset === '120_180s') {
    return `【本集时长上限：${spec.label}（总时长上限 ≤ ${spec.maxSec} 秒，约 ${spec.segmentRangeHint}）】
- 所有 shots 的 durSec 之和必须控制在 **≤ ${spec.maxSec} 秒**以内！
- **特别注意：${spec.maxSec} 秒只是上限，绝不要为了硬凑 120 秒下限而把单镜拉长到 8–13 秒注水！** 如果本集精炼后的高能戏份 70–110 秒就能干脆演完，就按 70–110 秒自然收口，绝不把 4 字短台词硬拖成 9 秒慢镜头！`
  }
  return `【本集时长预算：${spec.label}】
- 不硬性限制总时长上限，但同样必须严守短剧快节奏与「零废画面、单镜不注水」原则：单镜按 2–5 秒自然紧凑估算，砍掉拖沓寒暄、重复铺垫与非核心内心戏，绝不无故拉长浪费视频生成算力！`
}

const MAX_SCRIPT_RAW_CHARS = 12000

export function buildStoryboardRequest(
  extraction: ScriptExtraction,
  hint?: string,
  scriptText?: string,
  durationPreset?: EpisodeDurationPreset
): LlmRequest {
  const paceMode: ScriptPaceMode = extraction.paceMode ?? 'drama'
  const resolvedDuration = episodeDurationPresetOrDefault(
    durationPreset ?? extraction.durationPreset ?? DEFAULT_EPISODE_DURATION_PRESET
  )
  const isShotlist = extraction.docType === 'shotlist'
  const system =
    paceMode === 'infoflow'
      ? `${STORYBOARD_SYSTEM}\n\n${INFOFLOW_STORYBOARD_RULES}`
      : `${STORYBOARD_SYSTEM}\n\n${DRAMA_STORYBOARD_RULES}\n\n${buildDramaDurationRules(resolvedDuration)}`
  const trimmedScript = scriptText?.trim()
    ? scriptText.trim().length > MAX_SCRIPT_RAW_CHARS
      ? `${scriptText.trim().slice(0, MAX_SCRIPT_RAW_CHARS)}\n…（后续略）`
      : scriptText.trim()
    : undefined
  const modeNote =
    paceMode === 'infoflow' || isShotlist
      ? trimmedScript
        ? '与原剧本正文（优先严格遵循原剧本的镜头切点、时长、场景、人物与动作）'
        : ''
      : trimmedScript
        ? `与原剧本正文（保留核心剧情灵魂，按「${EPISODE_DURATION_PRESET_SPECS[resolvedDuration].label}」做短剧快节奏提纯、删减废戏与非核心内心戏）`
        : ''
  return {
    system,
    temperature: paceMode === 'drama' && !isShotlist ? 0.28 : 0.15,
    messages: [
      {
        role: 'user',
        content: `请按「${SCRIPT_PACE_MODE_LABELS[paceMode]}${
          paceMode === 'drama' ? ` / ${EPISODE_DURATION_PRESET_SPECS[resolvedDuration].label}` : ''
        }」根据以下结构化数据${modeNote}出分镜。${hint ? `约束：${hint}` : ''}\n${JSON.stringify({
          docType: extraction.docType,
          paceMode,
          ...(paceMode === 'drama' ? { durationPreset: resolvedDuration } : {}),
          // 只传角色身份与备注，严禁把试听虚构台词 voicePreview / voicePrompt 传给分镜模型，避免污染正片剧情
          characters: extraction.characters.map((c) => ({
            name: c.name,
            aliases: c.aliases,
            ...(c.notes ? { notes: c.notes } : {})
          })),
          scenes: extraction.scenes.map((scene, index) => ({
            sceneIndex: index + 1,
            name: scene.name,
            timeOfDay: scene.timeOfDay
          })),
          props: (extraction.props ?? []).map((prop) => ({ name: prop.name, scene: prop.scene })),
          dialogue: extraction.dialogue,
          ...(trimmedScript ? { scriptText: trimmedScript } : {})
        })}`
      }
    ]
  }
}

export const STORYBOARD_COMPRESS_SYSTEM = `你是资深爆款短剧精剪导演。你的任务是对一份偏长、拖沓或内心戏过多的初版分镜做「外科手术式精剪压缩」，直接输出精简后的完整 JSON：
{"shots":[{"sceneIndex":number,"size":string,"camera":string,"visual":string,"line":string?,"speaker":string?,"kind":"dialogue"|"vo"|"inner"|"action"?,"sound":string?,"durSec":number}],"notes":string[]}

【精剪铁律（绝不牺牲核心灵魂，绝不留废画面浪费算力）】
1. 必须完整保住原剧情的核心灵魂、核心人物关系、关键冲突升级、开场钩子与结尾悬念钩子。
2. 优先砍掉以下内容：
   - 重复表达同一情绪/信息的单人站桩内心戏（kind: "inner"）——把非核心内心戏直接删掉，或合并为 1 个 1.5–2.5s 的眼神/微表情/动作反应镜；
   - 无冲突的寒暄、过度解释、慢热空镜、来回走动过渡镜；
   - 连续多个同景别/固定机位的单调镜头（合并或拉紧节奏、切换景别）。
3. 严禁连续 2 镜及以上出现 inner 心声，整集 inner 镜头占比控制在 15% 以内，只保留最炸裂的核心内心金句。
4. 合理压缩过长单镜时长（无台词/短句 2–3.5s，中句 4–5.5s，严禁 10 字以内台词拍 8–13s 注水镜，严禁单镜 > 14.5s），确保保留下来的每句台词语义完整通顺，不拼病句。
5. 所有 sceneIndex 必须保留合法的 1 起场景序号，不得编造不存在的角色或场景；露脸镜头画面重心始终在脸，不逐项罗列身体零件清单。
6. notes 简洁写明本次精剪删掉了哪些冗余段落/内心戏、把哪些注水长镜压紧了、总时长从多少压到多少。`

export function buildStoryboardCompressRequest(input: {
  extraction: ScriptExtraction
  shots: ShotDraft[]
  durationPreset: EpisodeDurationPreset
  reasons: string[]
}): LlmRequest {
  const spec = EPISODE_DURATION_PRESET_SPECS[input.durationPreset]
  const currentSec = Math.round(input.shots.reduce((acc, s) => acc + s.durSec, 0) * 10) / 10
  const innerCount = input.shots.filter((s) => s.kind === 'inner').length
  const targetLine =
    spec.maxSec !== null
      ? `请把所有 shots 的 durSec 之和严格收紧到 **≤ ${spec.maxSec} 秒**以内（这是上限而非下限，不要凑时长注水；单镜严格按 2–5.5 秒自然紧凑节奏估算），同时控制内心戏占比 ≤ 15%、无连续内心戏、每句台词语义通顺完整。`
      : `请重点清理多余的内心戏、站桩水镜与 8–13 秒注水慢镜头（单镜按 2–5.5 秒紧凑节奏估算，内心戏占比 ≤ 15%、无连续内心戏），保留高密度冲突节奏与通顺台词。`
  return {
    system: STORYBOARD_COMPRESS_SYSTEM,
    temperature: 0.25,
    messages: [
      {
        role: 'user',
        content: `初版分镜（共 ${input.shots.length} 镜，合计 ${currentSec}s，含 ${innerCount} 镜内心戏）存在以下节奏问题：
- ${input.reasons.join('\n- ')}

目标档位：「${spec.label}」。${targetLine}
场景列表与初版分镜如下：
${JSON.stringify({
  scenes: input.extraction.scenes.map((scene, index) => ({ sceneIndex: index + 1, name: scene.name })),
  shots: input.shots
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
