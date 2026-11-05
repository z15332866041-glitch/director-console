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
规则：
1. dialogue 必须逐条列出剧本里的每一句台词，一行一条，不能返回空数组（除非剧本确实没有台词）。
2. 识别格式：「小明：走。」「小明:走」「（画外）小明：…」「小明（低语）：…」都要抽；括号内是表演提示，不是台词。
3. speaker 填说话人；旁白/画外音 kind 填 "vo"；纯动作描写不要放进 dialogue。
4. 台词 text 保留原句，不要改写、不要合并多句。
5. 场景名尽量用剧本里的叫法；无法确定说话人写“未知”。
6. 每个角色都要写 appearance（给生图用的外形提示词），按重要度控制篇幅：
   - 主角：40–80 字，写全年龄、性别、脸型、发型、发色、身材、服装、气质；
   - 配角：25–50 字，突出最有辨识度的 3–5 项；
   - NPC（路人/保安/服务员/司机/群演等）：15–30 字，但必须有区分度。
   不同 NPC 不得共用同一张脸、同一体型、同一服装风格，要给出各自不同的年龄、脸型、体型、发型、服装。
7. 重要度判断：推动主线、出场最多的是主角；有名字、有多句台词的是配角；只出现一两次的路人式角色是 NPC。
8. suggestions 给出 3–6 条需要人工确认的校验项（台词条数、场景缺素材、角色别名）。
不要编造不存在的角色或台词。`

export function buildExtractionRequest(structured: ScriptStructured): LlmRequest {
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
  const payload = JSON.stringify({ scenes })
  const truncated = scenes.length < structured.scenes.length
  return {
    system: EXTRACTION_SYSTEM,
    temperature: 0.1,
    messages: [
      {
        role: 'user',
        content: `请结构化以下剧本${truncated ? `（只给了前 ${scenes.length} 场，后续场次不在本次范围）` : ''}：\n${payload}`
      }
    ]
  }
}

/** LLM 漏抽台词时的程序兜底：识别「名字：台词」行 */
export function parseDialogueFallback(structured: ScriptStructured): {
  id: string
  sceneIndex: number
  speaker: string
  text: string
  kind: 'dialogue' | 'vo'
}[] {
  const out: { id: string; sceneIndex: number; speaker: string; text: string; kind: 'dialogue' | 'vo' }[] = []
  for (const scene of structured.scenes) {
    const lines = scene.text.split(/\r?\n/)
    for (const line of lines) {
      const m = /^\s*(?:[（(]([^）)]{1,12})[）)]\s*)?([\u4e00-\u9fa5A-Za-z0-9_·]{1,12})(?:\s*[（(]([^）)]{1,12})[）)])?\s*[：:]\s*(.+?)\s*$/.exec(line)
      if (!m) continue
      const hint = `${m[1] ?? ''}${m[3] ?? ''}`
      const speaker = m[2] ?? '未知'
      const text = m[4] ?? ''
      if (!text || text.length < 1) continue
      const kind = /画外|旁白|VO|os/i.test(hint) ? 'vo' : 'dialogue'
      out.push({ id: `fallback-${out.length + 1}`, sceneIndex: scene.index, speaker, text, kind })
    }
  }
  return out
}

export function parseExtraction(value: unknown): ReturnType<typeof ScriptExtractionSchema.parse> {
  try {
    return ScriptExtractionSchema.parse(value)
  } catch (e) {
    throw appError('validate', 'VALIDATION', `抽取结果不符合 schema：${e instanceof Error ? e.message : String(e)}`)
  }
}
