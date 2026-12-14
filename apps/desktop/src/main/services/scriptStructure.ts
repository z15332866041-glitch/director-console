import {
  DEFAULT_EPISODE_DURATION_PRESET,
  EPISODE_DURATION_PRESET_SPECS,
  PHASE_AUTO_LIMITS,
  SCRIPT_PACE_MODE_LABELS,
  ScriptExtractionSchema,
  appError,
  episodeDurationPresetOrDefault
} from '@dc/contracts'
import type {
  EpisodeDurationPreset,
  LlmRequest,
  ScriptDialogueKind,
  ScriptExtraction,
  ScriptPaceMode,
  ScriptStructured
} from '@dc/contracts'
import { capScriptPhases, isNarratorSpeaker } from '@dc/core'
import { ethnicityConstraint, hasEthnicityConstraint, resolveStorySetting } from './storySetting'
import { sceneNameOfTitle } from './sceneInference'

const MAX_CHARS = 14000

export const EXTRACTION_SYSTEM = `你是短剧剧本结构化助手。只输出一个 JSON 对象，不要解释、不要 Markdown。
字段：
{
  "docType": "prose" | "shotlist" | "mixed",
  "setting": {"era": string?, "country": string?, "region": string?, "note": string?},
  "characters": [{"name": string, "aliases": string[], "appearance": string?, "voice": string?, "voicePrompt": string?, "voicePreview": string?, "notes": string?, "phases": [{"name": string, "prompt": string, "parentName": string?, "trigger": string?}]?}],
  "scenes": [{"name": string, "era": string?, "light": string?, "mood": string?, "prompt": string?, "timeOfDay": string[]?, "phases": [{"name": string, "prompt": string, "parentName": string?, "trigger": string?}]?}],
  "props": [{"name": string, "prompt": string?, "scene": string?}],
  "dialogue": [{"id": string, "sceneIndex": number, "speaker": string, "text": string, "kind": "dialogue"|"vo"|"inner"|"action"}],
  "suggestions": string[]
}
规则：
1. dialogue 列出用于拍摄的有效台词，一行一条，不能返回空数组（除非剧本确实没有台词）。若是自带分镜表（shotlist）或信息流模式，须逐句完整列出；若是短剧模式的普通文字剧本（prose/mixed），必须按下方「短剧模式源头精炼原则」去掉水话与非核心内心戏，只保留推动剧情与冲突的精炼台词。
2. 识别格式：「小明：走。」「小明:走」「（画外）小明：…」「小明（低语）：…」都要抽；括号内是表演提示，不是台词。
3. speaker 填说话人。台词分三类，kind 必须判准：
   - "dialogue" 对白：画面里的角色开口说话（有引号/冒号的对白，正常开口）；
   - "vo" 介绍旁白：局外旁白/画外音式的介绍叙述，画面里所有人都不开口，speaker 一律填「旁白」。
     例：「二〇二一年三月十三号，他在这家便利店借过两千一百块钱」「五年后」「那天雨很大，街上没什么人」这类叙述 → vo；
   - "inner" 心声：画面中某个角色的第一人称内心活动，该角色不开口，speaker 填该角色本人。
     例：「他心想」「心里默念」「我不能再等了」「他暗暗发誓」这类心理活动 → inner；
   - "action"：纯动作/画面描写不是台词，不要放进 dialogue（宁可省略）。
   判断口诀：开口说出来的 → dialogue；对观众讲的介绍叙述 → vo；只在心里想的 → inner。主角、配角都可以有心声。
4. 心声只保留心里想的内容，不要加「他心想：」「（心声）」这类引导语；旁白不要加「旁白：」前缀。信息流模式与自带分镜表逐字保留原句；短剧普通文字剧本允许在保留核心原意与人物语气的前提下，精炼压缩冗长口水句与重复表达，避免把废台词带入后续分镜和视频生成浪费算力。
5. 场景名尽量用剧本里的叫法；无法确定说话人写“未知”。
   5.1 scenes 只列不同地点，按剧本首次出现顺序编号（第 1 个场景 = 1）；同一地点多次出现只留一条。
   5.2 dialogue.sceneIndex 必须填这句台词所在场景在 scenes 数组中的序号（从 1 开始，不能填 0）。
6. 先判断故事设定，再写角色外形。从剧本的年代线索、道具、称谓、场景、物价、台词推断：
   - setting.era：年代，如 "1990年代"、"当代"、"民国"、"清末"；
   - setting.country：国家，如 "中国"；
   - setting.region：地域，如 "北方小城"、"南方县城"、"上海"；
   - setting.note：社会背景/题材，如 "市井现实"、"年代情感"。
   线索不足时按 "当代"、"中国" 填写，不要留空。所有角色外形、场景提示词与道具提示词都必须服从这个设定。
7. 每个角色都要写 appearance（给生图用的外形提示词），第一项必须是族裔与国家（例：「中国人，东亚面孔」），再写年龄、性别、脸型、发型、发色、身材、服装、气质；服装、发型、道具必须符合 setting 的年代与地域，不能写成外国人或与年代不符的现代潮牌。按重要度控制篇幅：
   - 主角：40–80 字；
   - 配角：25–50 字，突出最有辨识度的 3–5 项；
   - NPC（路人/保安/服务员/司机/群演等）：15–30 字，但同样必须带族裔与国家，且必须有区分度。
   不同 NPC 不得共用同一张脸、同一体型、同一服装风格，要给出各自不同的年龄、脸型、体型、发型、服装。
8. 重要度判断：推动主线、出场最多的是主角；有名字、有多句台词的是配角；只出现一两次的路人式角色是 NPC。
9. 每个场景写一份 prompt（给场景生成图的提示词，中文）：只写环境——地点、时间、光线、材质、陈设、年代与地域感；必须服从 setting（年代/国家/地域），不要出现外国人、外国街道或与年代不符的现代物件；不要出现任何人物、人脸、身体或人影。同一场景只写一份基准（白天）描述，之后由程序派生夜图，不要按镜头重复写不同版本。
10. 每个场景判断 timeOfDay：剧本写白天/清晨/黄昏且以明亮光线为主写 ["day"]；夜景写 ["night"]；同一场景昼夜都出现写 ["day","night"]；判断不了写 ["day"]。
11. 从剧本里提取实际出现的可辨识物品/道具（props），最多 12 件：name 用剧本里的叫法；prompt 描述外观、材质、颜色、新旧与年代特征，同样必须服从 setting；scene 填它主要出现的场景名（不确定可省略）。没有道具给空数组，不要编造剧本里没有的物品。
12. suggestions 给出 3–6 条需要人工确认的校验项（台词条数、场景缺素材、角色别名、道具是否漏抽）。
13. 音色：凡是剧本里有对白的角色（dialogue / inner 的说话人）和旁白，都要写 voicePrompt 与 voicePreview；没有说话的角色可以不写，字段留空。
   - voicePrompt 是给音色设计模型的嗓音描述，六槽位按顺序一句话写完、只用逗号断句、最后句号：
     人物画像（年龄感＋性别＋身份职业）→ 音高档位 → 音质与共鸣、气声 → 咬字/口音/尾音 → 情绪底色 → 语速节奏 → 使用场景＋禁忌。
     长度 80–120 字（硬上限 150）。只用可感知的声学词：音高 低沉/中低/中高/偏高清亮；音质 沙哑/颗粒感/磁性/圆润/干净/通透/厚实/薄/冷/油滑；
     共鸣 胸腔共鸣厚/鼻腔共鸣重/头腔明亮/共鸣扁；气声 气声多/声音发虚/中气足/压着说话；咬字 咬字干脆/字正腔圆/吞音多/尾音上挑/尾音下压/尾音拖长；
     口音 北方口音/京腔/东北口音/川渝口音/江浙口音/港台腔。
   - 只写情绪底色（克制/温和/冷淡/疲惫/紧绷/热络/谄媚/疏离/带压迫感），绝不写此刻的表演（正在哭/正在吼/正在崩溃）。
     禁止：明星或知名角色名、主观评价（好听/有魅力/帅）、自相矛盾、纯文学比喻当主描述、中英混写、一条描述两个人；"不要 XXX" 最多 2 条。
   - voicePreview 是会被真实念出来做参考音的中性试听句，28–38 字（约 6–8 秒，确保 ≥5s 高保真音色克隆，同时多人场景自动裁剪为 10s/5s）：
     不要出现角色姓名（避免视频模型把人名串词念进成片）、不要直接抄剧里台词，用自然平实的日常句子即可（如「今天下午天气不错，窗外风很轻，我先把桌上的东西收拾整齐，待会儿再出门逛逛。」），不要生僻字/多音字/中英混排。
   - 旁白单独写一条 character（name 固定填「旁白」），按「非主角旁白」写：四十岁上下的男性旁白，中低音，音色干净稳，共鸣位置靠前，
     咬字标准但不端播音腔，语速中等偏慢、句末留白，语气冷静旁观、略带悲悯，用于短剧开场与段落过场，不要播音腔，不要戏剧化表演。
   - 同性别角色至少在音高档位 / 语速档位 / 口音咬字 / 音质 / 能量里拉开 2 项；主角要有一个可反复认出的声学锚点（沙哑颗粒/鼻腔共鸣/尾音上扬/气声多），配角不得与主角同锚点。
14. 阶段树（角色/场景通用，phases 可选，没有真实变化就不给该字段或给空数组）：
   只提取剧本里确有变化的阶段——换装、受伤、变强/蜕变、场景被毁、翻新/改造等；同一造型从始至终没变过，就不要写 phases，不要为了凑数编造。
   - name：阶段名，用剧本里的叫法或最简描述（如「受伤」「西装」「被砸毁」）；
   - prompt：本阶段相对上一个阶段真正改变的外形/环境提示词（中文）。角色写脸、发型、服装、伤妆、气质的变化；场景写损坏、翻新、陈设与光线变化。只写变化部分，不要重复整段基准外形/环境；
   - parentName：父阶段名，必须与同一条目里另一个 phases[].name 完全一致；根阶段省略。阶段是树，不要合并分支；
   - trigger：剧本里触发该阶段的线索关键词（如「受伤」「换上西装」「雨夜被砸」），用顿号分隔 2–4 个短词，供按段选参考图命中；根阶段可不写。
   数量上限（只统计自动抽取）：主角/重要配角最多 9 个阶段，NPC 最多 2 个，场景最多 3 个；没有足够变化时少给甚至不给。根阶段优先放第一个。
不要编造不存在的角色或台词。`

const PACE_MODE_EXTRACT_HINT: Record<ScriptPaceMode, string> = {
  drama: `【当前拆解模式：短剧模式（drama）— 源头精炼去水，拒绝算力浪费】
- 输出 "paceMode": "drama"。
- 说话人名称必须与 characters[].name 保持完全一致（有别名记在 aliases，不要一会儿用本名一会儿用简称）。
- 如果原剧本已自带清晰分镜表（镜头编号/时间轴/景别动作），docType 填 "shotlist"，完整尊重原分镜台词，scenes[].name 尽量沿用剧本里的简称。
- 如果原剧本是普通文字剧本/小说风剧本（docType 为 "prose" 或 "mixed"），请在抽取阶段就以「爆款短剧编剧」标准做源头提纯，避免后续生成大量无聊废画面浪费算力：
  1. 【保核心灵魂，砍水话过渡】：核心人物关系、主线冲突升级、关键反转与爽点/悬念钩子必须完整保留；无冲突寒暄、重复铺垫、自我重复的解释句一律精炼或删减，不硬塞进 dialogue。
  2. 【只保留核心内心戏（严格降噪）】：普通心理描写、情绪铺垫、复述画面已发生事实的心理活动一律**不要抽成 inner**（留给分镜通过眼神、微表情、动作、道具演出来）；只有真正制造强烈反差、揭露隐情或引爆反转的**核心内心金句**才抽为 inner，且每条尽量精炼在 15 字以内，严禁连续堆砌多条 inner 独白。
  3. 【精炼旁白（vo）】：能用画面或对手戏交代的背景，不要抽成大段说明式旁白；只保留必要的时间跳转或强悬念开场/收尾旁白。
  4. 【写明提纯建议】：在 suggestions 中用 1–2 条说明本次精炼删减了哪些拖沓段落/非核心内心戏，以及如果原剧本内容量明显超出单集容量、建议先拆分成多集的提醒。`,
  infoflow: `【当前拆解模式：信息流模式（infoflow）】
- 输出 "paceMode": "infoflow"。
- 这是快节奏信息流/同城带货广告：按「钩子开场 → 品牌/活动 → 卖点/原价锚点 → 击穿现价 → 地标/催单收口」的短促气口逐句拆分 dialogue，每句短小有力、适合 4.5–5.5 字/秒快节奏口播，绝不把多个卖点揉成长句。
- 如果原剧本已自带分镜表/逐镜头拆解（含镜头1/2/3、时间轴、景别、动作），docType 填 "shotlist"（或 "mixed"），并严格保证每句 dialogue.sceneIndex 对应它所属镜头的真实场景（例如镜头1室外=1，镜头2室内=2，镜头3室外=1）。
- scenes[].name 必须简短且严格沿用剧本里的叫法（如「山西瑞康门店外」「超市室内货架前」），不要每次抽取随意拉长或换名字。
- 说话人名称必须与 characters[].name 保持完全一致（例如角色名是「兰姐」就统一填「兰姐」，原名或昵称记在 aliases，避免后续音色与说话人编号错位）。
- 主播角色的 voicePrompt 必须明确写出高能量、语速偏快、吐字干脆、热情有感染力的推销口播质感，不要写成平淡朗读或播音腔。
- 核心商品/产品包装必须抽进 props 并写清包装主色调与外观特征；场景按实际出镜地点精简归并。`
}

/** 项目里已有的场景/道具名：喂给模型，让它沿用原名，别再为同一个地点造一个新名字。 */
export interface ExistingAssetNames {
  scenes: string[]
  props: string[]
}

const MAX_EXISTING_HINT = 40

/**
 * 「已有资产」提示：结构性拆解每次都会重新跑，模型不知道资产表里已经有什么，
 * 同一个门店会被写成「山西瑞康门店外」/「山西瑞康门店门口外」/「门店正门」三个场景，
 * 道具也会被拆成「透明大圆框眼镜」「透明细框圆眼镜」两条。把已有名字直接摆给它，
 * 并要求一字不改地复用，是唯一能从源头止住重复的办法（同步层的同名匹配只是兜底）。
 */
export function existingAssetsHint(existing: ExistingAssetNames | undefined): string {
  const scenes = (existing?.scenes ?? []).map((s) => s.trim()).filter(Boolean).slice(0, MAX_EXISTING_HINT)
  const props = (existing?.props ?? []).map((s) => s.trim()).filter(Boolean).slice(0, MAX_EXISTING_HINT)
  if (scenes.length === 0 && props.length === 0) return ''
  const lines = ['', '', '【本项目已有资产（先查这张表，别再造重复的）】']
  if (scenes.length > 0) lines.push(`场景：${scenes.join('、')}`)
  if (props.length > 0) lines.push(`道具：${props.join('、')}`)
  lines.push(
    '规则：剧本里的地点/物品如果上面已经有同一个，name 必须一字不改地沿用列表里的写法（不要改写成「门口」「正门」「室内」「外景」这类变体，也不要换成近义词），由程序复用已有资产；',
    '只有剧本里确实新出现、列表里完全没有的地点/物品，才允许新增。宁可少建一条，也不要给同一个东西再造一个名字相近的新资产。'
  )
  return lines.join('\n')
}

function dramaDurationExtractHint(durationPreset: EpisodeDurationPreset): string {
  const spec = EPISODE_DURATION_PRESET_SPECS[durationPreset]
  if (durationPreset === 'unlimited') {
    return `\n\n【短剧单集时长档位：${spec.label}】\n- 不硬限制总时长，但同样严格执行短剧源头精炼：删净无冲突水话、重复铺垫与非核心内心戏，保证每条进入分镜的台词都有戏可拍、不浪费视频生成算力。`
  }
  return `\n\n【短剧单集时长档位：${spec.label}（目标成片 ${spec.minSec}–${spec.maxSec} 秒，约 ${spec.segmentRangeHint}）】\n- 抽取 dialogue 时请按该单集时长控制体量（参考：${spec.dialogueCharHint}），优先保留高冲突、强推进、带钩子的核心台词与极少数核心内心金句。\n- 若原剧本有效高能剧情本身远超本档位单集容量，请在保留核心主线的同时，在 suggestions 里明确提示「原文内容超过单集容量，建议先用 AI 精炼分集再逐集抽取」。`
}

export function buildExtractionRequest(
  structured: ScriptStructured,
  paceMode: ScriptPaceMode = 'drama',
  existing?: ExistingAssetNames,
  durationPreset: EpisodeDurationPreset = DEFAULT_EPISODE_DURATION_PRESET
): LlmRequest {
  const resolvedDuration = episodeDurationPresetOrDefault(durationPreset)
  const scenes: { index: number; title: string; text: string }[] = []
  let budget = MAX_CHARS
  for (const s of structured.scenes) {
    const text = s.text.length > 3000 ? `${s.text.slice(0, 3000)}…` : s.text
    const item = { index: s.index, title: s.title, text }
    const size = JSON.stringify(item).length
    if (size > budget && scenes.length > 0) break
    scenes.push(item)
    budget -= size
  }
  const payload = JSON.stringify({
    paceMode,
    ...(paceMode === 'drama' ? { durationPreset: resolvedDuration } : {}),
    scenes
  })
  const truncated = scenes.length < structured.scenes.length
  const durationHint = paceMode === 'drama' ? dramaDurationExtractHint(resolvedDuration) : ''
  return {
    system: `${EXTRACTION_SYSTEM}\n\n${PACE_MODE_EXTRACT_HINT[paceMode]}${durationHint}${existingAssetsHint(existing)}`,
    temperature: paceMode === 'drama' ? 0.2 : 0.1,
    messages: [
      {
        role: 'user',
        content: `请按「${SCRIPT_PACE_MODE_LABELS[paceMode]}${
          paceMode === 'drama' ? ` / ${EPISODE_DURATION_PRESET_SPECS[resolvedDuration].label}` : ''
        }」结构化以下剧本${truncated ? `（只给了前 ${scenes.length} 场，后续场次不在本次范围）` : ''}：\n${payload}`
      }
    ]
  }
}

/**
 * 保证抽取结果里的场景有名字：LLM 漏抽 scenes 时，用已经解析出的剧本场标题兜底。
 * 只补空结果，不改已有场景，避免覆盖模型判断。
 */
export function ensureExtractionScenes(structured: ScriptStructured, extraction: ScriptExtraction): ScriptExtraction {
  if (extraction.scenes.some((scene) => scene.name.trim())) return extraction
  const names: string[] = []
  for (const scene of structured.scenes) {
    const name = sceneNameOfTitle(scene.title)
    if (name && !names.includes(name)) names.push(name)
  }
  if (names.length === 0) return extraction
  return { ...extraction, scenes: names.map((name) => ({ name })) }
}

/**
 * 把「台词 → 场景」的归属写正：优先按整场剧本正文匹配，匹配不到才用 LLM 给的 sceneIndex（0 起按 1 起修正）。
 * 这样后续分镜/建段拿到的 sceneIndex 始终是 scenes 数组的 1 起序号，不再依赖临时推断。
 */
export function normalizeSceneAssignments(
  structured: ScriptStructured,
  extraction: ScriptExtraction
): { extraction: ScriptExtraction; fixed: number } {
  const names = extraction.scenes.map((scene) => scene.name.trim())
  if (names.length === 0) return { extraction, fixed: 0 }
  const indexOfName = (name: string): number => {
    const key = name.trim()
    if (!key) return -1
    const exact = names.findIndex((item) => item === key)
    if (exact >= 0) return exact
    return names.findIndex((item) => item.includes(key) || key.includes(item))
  }
  let fixed = 0
  const dialogue = extraction.dialogue.map((line) => {
    let at = -1
    const needle = line.text.trim()
    if (needle) {
      for (const scene of structured.scenes) {
        if (!scene.text.includes(needle)) continue
        at = indexOfName(sceneNameOfTitle(scene.title))
        if (at >= 0) break
      }
    }
    if (at < 0) {
      const raw = Number(line.sceneIndex)
      if (Number.isInteger(raw) && raw >= 1 && raw <= names.length) at = raw - 1
      else if (raw === 0) at = 0
    }
    if (at < 0) return line
    if (line.sceneIndex === at + 1) return line
    fixed++
    return { ...line, sceneIndex: at + 1 }
  })
  return fixed > 0 ? { extraction: { ...extraction, dialogue }, fixed } : { extraction, fixed: 0 }
}

/** LLM 漏抽台词时的程序兜底：识别「名字：台词」行，并区分旁白 / 心声 / 对白 */
export function parseDialogueFallback(structured: ScriptStructured): {
  id: string
  sceneIndex: number
  speaker: string
  text: string
  kind: ScriptDialogueKind
}[] {
  const out: { id: string; sceneIndex: number; speaker: string; text: string; kind: ScriptDialogueKind }[] = []
  for (const scene of structured.scenes) {
    const lines = scene.text.split(/\r?\n/)
    for (const line of lines) {
      const m = /^\s*(?:[（(]([^）)]{1,12})[）)]\s*)?([\u4e00-\u9fa5A-Za-z0-9_·]{1,12})(?:\s*[（(]([^）)]{1,12})[）)])?\s*[：:]\s*(.+?)\s*$/.exec(line)
      if (!m) continue
      const hint = `${m[1] ?? ''}${m[3] ?? ''}`
      const speaker = m[2] ?? '未知'
      const text = m[4] ?? ''
      if (!text || text.length < 1) continue
      // 心声标记优先：(心声)/(内心)/(独白) 都是心里在说、嘴不动；其余画外/旁白/叙述者写法则归旁白
      const kind: ScriptDialogueKind = /心声|内心|独白/.test(hint)
        ? 'inner'
        : /画外|旁白|叙述|VO|OS/i.test(hint) || isNarratorSpeaker(speaker)
          ? 'vo'
          : 'dialogue'
      out.push({ id: `fallback-${out.length + 1}`, sceneIndex: scene.index, speaker, text, kind })
    }
  }
  return out
}

export function parseExtraction(value: unknown): ScriptExtraction {
  try {
    return capExtractionPhases(normalizeExtractionAppearance(ScriptExtractionSchema.parse(value)))
  } catch (e) {
    throw appError('validate', 'VALIDATION', `抽取结果不符合 schema：${e instanceof Error ? e.message : String(e)}`)
  }
}

/**
 * 自动抽取阶段上限（软限）：角色 9、场景 3；NPC 的 2 在资产同步时按角色重要度再收紧。
 * 手动保存（saveExtraction）不经过这里，可以超过上限。
 */
export function capExtractionPhases(extraction: ScriptExtraction): ScriptExtraction {
  let changed = false
  const characters = extraction.characters.map((character) => {
    const phases = character.phases ?? []
    if (phases.length === 0) return character
    const capped = capScriptPhases(phases, PHASE_AUTO_LIMITS.character)
    if (capped.length === phases.length) return character
    changed = true
    return { ...character, phases: capped }
  })
  const scenes = extraction.scenes.map((scene) => {
    const phases = scene.phases ?? []
    if (phases.length === 0) return scene
    const capped = capScriptPhases(phases, PHASE_AUTO_LIMITS.scene)
    if (capped.length === phases.length) return scene
    changed = true
    return { ...scene, phases: capped }
  })
  return changed ? { ...extraction, characters, scenes } : extraction
}

/**
 * 抽取结果兜底：LLM 偶尔漏写族裔时，按故事设定补「中国人，东亚面孔」等约束，
 * 保证角色库里的 appearance 都带国家/族裔，生图不会跑成外国人。
 */
export function normalizeExtractionAppearance(extraction: ScriptExtraction): ScriptExtraction {
  const setting = resolveStorySetting(extraction.setting)
  const ethnicity = ethnicityConstraint(setting)
  let changed = false
  const characters = extraction.characters.map((character) => {
    const appearance = (character.appearance ?? '').trim()
    if (!appearance || hasEthnicityConstraint(appearance, setting)) return character
    changed = true
    return { ...character, appearance: `${appearance}，${ethnicity}` }
  })
  return changed ? { ...extraction, characters } : extraction
}

/**
 * 抽取阶段兜底：场景没有 prompt 时按场景名 + 故事设定补一条占位提示词，
 * 保证资产页能直接一键生成；已有 prompt 原样保留，不覆盖用户/模型写好的内容。
 */
export function fillMissingScenePrompts(extraction: ScriptExtraction): ScriptExtraction {
  const setting = resolveStorySetting(extraction.setting)
  const place = [setting.era, setting.country, setting.region].filter(Boolean).join('')
  let changed = false
  const scenes = extraction.scenes.map((scene) => {
    if (scene.prompt?.trim()) return scene
    changed = true
    const parts = [
      place ? `${place}` : '',
      scene.name.trim(),
      scene.light?.trim() ? scene.light.trim() : '',
      scene.mood?.trim() ? `${scene.mood.trim()}氛围` : '',
      '环境空镜，无人物'
    ].filter(Boolean)
    return { ...scene, prompt: parts.join('，') }
  })
  return changed ? { ...extraction, scenes } : extraction
}

/**
 * 合并同名场景：同一地点多次出现时只保留一条，昼夜需求取并集。
 * 名称做去空白/全半角括号归一后再比较，避免「便利店门口」「便利店门口 」被当成两个场景。
 */
export function normalizeExtractionScenes(extraction: ScriptExtraction): ScriptExtraction {
  const keyOf = (name: string): string => name.trim().replace(/\s+/g, '').replace(/[（）()]/g, '')
  const map = new Map<string, ScriptExtraction['scenes'][number]>()
  for (const scene of extraction.scenes) {
    const key = keyOf(scene.name)
    if (!key) continue
    const existing = map.get(key)
    if (!existing) {
      map.set(key, { ...scene, name: scene.name.trim() })
      continue
    }
    const mergedTime = new Set([...(existing.timeOfDay ?? []), ...(scene.timeOfDay ?? [])])
    map.set(key, {
      ...existing,
      ...(mergedTime.size ? { timeOfDay: [...mergedTime] } : {}),
      ...(existing.prompt?.trim() ? {} : { prompt: scene.prompt })
    })
  }
  return { ...extraction, scenes: [...map.values()] }
}
