import {
  ACTION_GENRE_RULES,
  INFOFLOW_LEVEL_RULES,
  PROMPT_LEVEL_LABELS,
  PROMPT_LEVEL_RULES,
  genreOrDefault,
  promptLevelOrDefault
} from '@dc/contracts'
import type { LlmRequest, PromptLevel, SegmentGenre } from '@dc/contracts'

/**
 * 档位动作与语气重写：渲染提示词前，用一次 LLM 调用把该段所有 shot.visual 按档位重写，
 * 同时为有台词的镜头产出贴合语境的说话语气（tone），避免成片一律「平静说」。
 * 台词原文、说话人、景别、镜头时长一律不交给 LLM 改。
 * 结果只写进本次 prompt_rev，不覆盖 shot 表。
 *
 * 【镜头重心】实测教训（段6 近景切头）：visual 里堆「重心压在前脚、脚跟触地、
 * 手指收拢、指节蹭裤缝、肩线不动」这类身体细部，会把视频模型的构图注意力从
 * 人物面部拉到下半身，近景/中景就会把头顶裁出画。因此这里要求以面部与视线为
 * 画面重心，动作只写一个、只写能改变画面的那一个，不逐项罗列身体零件。
 */

export interface VisualShotInput {
  no: number
  size: string | null
  camera: string | null
  visual: string
  line: string | null
  speaker: string | null
  /** 台词分类：dialogue 开口对白 / vo 旁白 / inner 心声 / action 动作 */
  lineKind?: string | null
  /** 本镜同框但无台词的配角名单（如双人同框内心独白时的对手角色），必须为其安排明确的无声正向动作 */
  silentCoStars?: string[]
}

export interface VisualRewriteItem {
  no: number
  visual: string
  /** 双人对手戏内心独白专用：前拍过肩/前后景关系交代画面（无台词、配角仅露肩背侧影） */
  establishVisual?: string
  /** 该镜对白的说话语气/情绪修饰语（如「震惊高亢、语速急促地」「压低声音、略带迟疑地」）；无台词可省略 */
  tone?: string
}

export function isInfoflowStyle(styleId: string | null | undefined): boolean {
  return styleId === 'minimax-h3-infoflow'
}

export const VISUAL_REWRITE_SYSTEM = `你是短剧动作与表演指导。按【表演档位】重写每个镜头的动作描述（visual），并为有台词的镜头给出贴合语境的说话语气（tone），让视频模型直接拍出真实的表演与情绪。
只输出 JSON：{"shots":[{"no":number,"visual":string,"establishVisual":string?,"tone":string?}]}
硬约束：
- 每个输入的镜头都必须返回一条，no 与输入完全一致，不得增删镜头。
- 只改动作、表情与说话语气；台词原文、说话人、景别、运镜、时长都不是你改的内容，也不要在 visual 里复述台词、加字幕描述，**更严禁在 visual 里写「语速飞快」「声音清脆」「背景音乐轻轻放着」「轻音乐」等声音/音乐描写**（实测会被视频模型直接念进嘴里或唱出带歌词歌声！声音语气只放 tone）。
- 严格忠于输入镜头已有的剧情动作与出镜方式：如果输入镜头写明「不露脸 / 仅手部入画 / 产品特写」，严禁擅自改成露脸表情，必须保持纯手部动作与产品展示，并在 tone 里写画外口播语气。
- 【核心道具、物理因果与基础姿势必须 100% 保留（严禁洗丢！）】：原 visual 里明确写出的**核心道具与载体**（如存折、银行卡、手机计算器、纸上的红线、塑料盆、打包纸箱）、**环境物理因果**（如雨夜天花板滴水落进盆里）以及**人物基础姿势/位置**（如蹲在地上、坐在纸箱旁），必须在重写后的 visual 里完整保留，绝不允许为了写微表情或精简字数把这些关键物件/因果删掉（否则视频模型会画丢存折、把漏水画成手指滴水、把在纸上画线画成拿笔戳手机）！
- 【纯手部/道具特写严禁混入肩膀与面部动作】：如果原 visual 的主体是纯手部或道具特写（如手指按计算器、推塑料盆），只写手部与道具的清晰动作，严禁硬塞「肩膀落下」「下颌松开」「眼神」等会让景别崩坏的身体部位描写。
- 不新增原剧本外的新人物、新道具或新剧情事实；不写场景光线与美术（交给参考图）。
- 动作简洁克制：主角写清一个核心动作、起止与视线落点；若本镜存在同框无台词配角（silentCoStars 非空）且为旁白（vo），需额外写一句该配角明确具体的无声正向动作。
- 画面重心放在人物面部与视线：身体其余部位只在确有必要交代这一个动作时带一笔，不逐项罗列重心、脚步、脚跟、手指、手腕、肩线、髋部等细部，不写多部位并列的动作工序。越近的景别越只写脸与视线。
- 情绪必须落到可见的面部动作：嘴角、眉、下颌、眼神、呼吸、停顿；不写「伤心」「紧张」「愤怒」这类抽象情绪词，也不靠手部小动作堆情绪。
- 【旁白（vo）与内心独白（inner）纯画面出片规则】：当镜头的 lineKind 为 "inner"（内心独白）或 "vo"（旁白）时，本镜只生成纯画面与环境声，配音交由后期用户自行 TTS 制作：
  1. 绝不要在 visual 中描写开口说话动作，也不要堆砌「闭口」「不出声」「严禁对口型」等负面口型词；
  2. 专注把人物此刻安静的眼神、微表情、呼吸停顿和道具动作写具体；若同框有其他配角，写出自然安静的对手状态即可；
  3. 旁白/心声镜头视频本身不出人声，tone 可直接省略。
- 有开口对白（dialogue）的镜头必须填 tone（4–12 字中文语气修饰语，如「急促压低声音、略带紧张地」「尾音微颤、眼眶发红地」「语气干脆、带着笑意地」），严禁一律写「平静」。无开口对白（action / inner / vo）的镜头可省略 tone。
- 不重复介绍人物外观和场景（交给参考图）。
- 不解释、不输出 Markdown、不输出代码块。`

export const INFOFLOW_VISUAL_REWRITE_SYSTEM = `你是爆款信息流短视频与同城带货广告的表演指导。按【表演档位】重写每个镜头的动作与面部表情（visual），并为有台词的镜头给出符合信息流推销语气的说话语气（tone）。
只输出 JSON：{"shots":[{"no":number,"visual":string,"tone":string?}]}
硬约束：
- 每个输入的镜头都必须返回一条，no 与输入完全一致，不得增删镜头。
- 表演基调必须是「高能量同城/信息流带货主播面对面推销」：露脸镜头直视镜头强互动、面部表情饱满生动、语速紧凑带重音爆点，彻底去掉僵硬站桩与平淡播音腔。
- 严格遵循输入镜头已有的剧本动作与出镜方式：若输入镜头明确写明「不露脸 / 仅手部入画 / 产品特写」（如手部托举产品袋并用食指点卖点），必须保留「不露脸、仅手部入画」的构图与具体手部动作，绝不强行改成露脸说话，只需把 tone 写成画外高能量推销口播！
- 按台词功能匹配面部表情与带货动作：
  · 开场钩子句（如震惊/痛点/喊家人们）：抬眉瞪眼制造反差、身体微前倾拉近镜头感，神态抓人；
  · 卖点/活动介绍句：眼神发亮带热络笑意、顺势举品贴近脸侧或手势指向门头/产品，随重音轻点强调；
  · 价格锚点/击穿低价句：先微顿强调原价，报现价时眉眼上扬、嘴角扬起、神态笃定有冲劲；
  · 地标/催单收口句：灿烂微笑眉眼弯起、冲镜头热情招手或点头示意，亲切有信任感。
- 画面重心始终在人物面部、眼神与手中的产品，不逐项罗列脚步、肩线、指节等身体零件，避免近景切头。
- 有台词的镜头必须填 tone（4–14 字中文推销语气修饰语，如「极度震惊、高亢急促地喊」「语速加快、兴奋热情地报喜」「先微顿再抬高声调、重音干脆地喊出」「满脸笑意、热情上扬地催单」），严禁写「平静」「平淡」。
- 只改动作表情与 tone；不改台词原文、说话人、景别与时长；不在 visual 里复述台词或提任何文字/字幕词。
- 不重复介绍人物外观和场景（交给参考图）。
- 不解释、不输出 Markdown、不输出代码块。`

export function buildVisualRewriteRequest(input: {
  level: PromptLevel
  genre: SegmentGenre
  styleId?: string
  shots: VisualShotInput[]
}): LlmRequest {
  const level = promptLevelOrDefault(input.level)
  const genre = genreOrDefault(input.genre)
  const infoflow = isInfoflowStyle(input.styleId)
  const levelRules = infoflow ? [...INFOFLOW_LEVEL_RULES[level]] : [...PROMPT_LEVEL_RULES[level]]
  const payload = {
    styleMode: infoflow ? 'infoflow' : 'drama',
    level,
    levelLabel: PROMPT_LEVEL_LABELS[level],
    levelRules,
    genre,
    genreRules: !infoflow && genre === 'action' ? [...ACTION_GENRE_RULES] : [],
    shots: input.shots.map((shot) => ({
      no: shot.no,
      size: shot.size ?? '',
      camera: shot.camera ?? '',
      visual: shot.visual,
      line: shot.line ?? '',
      speaker: shot.speaker ?? '',
      ...(shot.lineKind ? { lineKind: shot.lineKind } : {}),
      ...(shot.silentCoStars?.length ? { silentCoStars: shot.silentCoStars } : {})
    }))
  }
  const coStarDirectives = !infoflow
    ? input.shots
        .filter((s) => s.lineKind === 'inner' || s.lineKind === 'vo')
        .map(
          (s) =>
            `提示：第 ${s.no} 镜为${s.lineKind === 'inner' ? '心声' : '旁白'}纯画面镜头（视频不出人声，后期自行 TTS 配音），只需写自然克制的画面表演与道具动作，保留全部原道具与姿势，不要写说话动作或「闭口/不出声」负面词，tone 可省略。`
        )
    : []
  return {
    system: infoflow ? INFOFLOW_VISUAL_REWRITE_SYSTEM : VISUAL_REWRITE_SYSTEM,
    temperature: infoflow ? 0.5 : 0.4,
    messages: [
      {
        role: 'user',
        content: `${infoflow ? '模式：信息流广告推销专用；' : ''}档位：${PROMPT_LEVEL_LABELS[level]}（${level}）${!infoflow && genre === 'action' ? '；武戏' : !infoflow ? '；文戏' : ''}${
          coStarDirectives.length ? `\n${coStarDirectives.join('\n')}` : ''
        }
请按规则重写下面每个镜头的动作描写（visual）与台词说话语气（tone）。输入：
${JSON.stringify(payload)}`
      }
    ]
  }
}

/** 解析 LLM 返回的 {"shots":[...]}；坏数据直接抛错，由调用方回退原文并 warning。 */
export function parseVisualRewrite(value: unknown): VisualRewriteItem[] {
  const raw = value as { shots?: unknown } | null
  const list = raw && typeof raw === 'object' ? raw.shots : null
  if (!Array.isArray(list)) throw new Error('动作重写缺少 shots 数组')
  const out: VisualRewriteItem[] = []
  const seen = new Set<number>()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const no = Number((item as { no?: unknown }).no)
    const visual = (item as { visual?: unknown }).visual
    const toneRaw = (item as { tone?: unknown }).tone
    const establishRaw = (item as { establishVisual?: unknown }).establishVisual
    if (!Number.isInteger(no) || no < 1) continue
    if (typeof visual !== 'string' || !visual.trim()) continue
    if (seen.has(no)) continue
    seen.add(no)
    const tone = typeof toneRaw === 'string' && toneRaw.trim() ? toneRaw.trim() : undefined
    const establishVisual =
      typeof establishRaw === 'string' && establishRaw.trim() ? establishRaw.trim() : undefined
    out.push({
      no,
      visual: visual.trim(),
      ...(establishVisual ? { establishVisual } : {}),
      ...(tone ? { tone } : {})
    })
  }
  if (out.length === 0) throw new Error('动作重写没有返回任何有效镜头')
  return out
}
