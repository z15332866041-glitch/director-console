import {
  ACTION_GENRE_RULES,
  PROMPT_LEVEL_LABELS,
  PROMPT_LEVEL_RULES,
  genreOrDefault,
  promptLevelOrDefault
} from '@dc/contracts'
import type { LlmRequest, PromptLevel, SegmentGenre } from '@dc/contracts'

/**
 * MiniMax H3 V3 英文骨架结构化转换器（完整落地《MiniMax H3 对白提示词避坑指南 V3》21 条实测规则）：
 * - 规则 1 / 13：<d>[Chinese] 原文</d> 以外全部用英文，画面文字保留在英文双引号内（如 `labeled "连廊"`）；台词由确定性代码逐字填入。
 * - 规则 2：<d> 前只留 `At 00:XX.XXX (S1) says:`，后只留 `Then she/he closes her/his mouth.`，绝不写语气/声音/情绪词。
 * - 规则 3：声音描述只放 subject_definitions 的 `Voice: ...`（仅开口说话角色）。
 * - 规则 4 / 7：summary 只写四要素（方括号前缀 + 参考关系 + 空间锚点 + 正面列举人声及“在镜头开头说”），绝不写剧情梗概与音频否定句。
 * - 规则 5 / 6：静音/旁白/心声镜头只写 `lips closed` / `No one speaks.`；overall_soundscape 只写物理环境声（严禁 voice/人声/music），non_diegetic_music 固定 `N/A`。
 * - 规则 8 / 9：每镜显式写清出镜人（允许安全的英文画面否定如 `her face is not in frame` / `no people in frame`），走位写清起点/方向/终点。
 * - 规则 10：每个镜头写清起始状态；多步骤或 ≥3.5s 镜头拆成带时间区间的 2 段小动作（如 `From 5.5 to 6.8s ...; from 6.8 to 9.7s ...`），避免前摇与丢动作。
 * - 规则 11 / 12：镜头内写具体场景地标（尤其 9:16 竖屏配横屏场景图时）；运动镜头标明起点构图、速度、终点构图。
 * - 规则 14 / 15 / 16 / 20：道具逐镜重复锚定尺寸与同一性；含小字道具平放桌面占小面积不举脸前；写清道具落点与空手状态；逐镜核查道具与光源逻辑自洽。
 */

export interface H3SkeletonCharacterInput {
  name: string
  pictureNo: number | null
  speakerTag: string | null
  gender: 'female' | 'male'
  appearance: string
  voicePrompt: string
}

export interface H3SkeletonSceneInput {
  name: string
  pictureNo: number | null
  layout: string
}

export interface H3SkeletonPropInput {
  name: string
  pictureNo: number | null
  usage: string
}

export interface H3SkeletonShotInput {
  no: number
  startSec: number
  endSec: number
  durSec: number
  size: string
  camera: string
  visual: string
  sound: string
  hasDialogue: boolean
  speaker: string
  lineKind: string
  dialogueLine: string
  silentCoStars?: string[]
}

export interface H3SkeletonCharacterOut {
  name: string
  englishName: string
  keepDesc: string
  voiceDesc?: string
}

export interface H3SkeletonSceneOut {
  name: string
  englishName: string
  desc: string
}

export interface H3SkeletonPropOut {
  name: string
  englishName: string
  desc: string
}

export interface H3SkeletonShotOut {
  no: number
  sizeEn: string
  framingEn: string
  actionEn: string
  cameraEn?: string
}

export interface H3EnglishSkeletonResult {
  characters: H3SkeletonCharacterOut[]
  scenes: H3SkeletonSceneOut[]
  props: H3SkeletonPropOut[]
  spatialAnchor: string
  shots: H3SkeletonShotOut[]
  soundscapeEn: string
}

export const H3_ENGLISH_SKELETON_SYSTEM = `You are a MiniMax H3 (Ref2VA) film prompt director. Convert the Chinese short-drama segment into clean, concise ENGLISH structured JSON so the video model produces zero leaked dialogue and exact framing, props, and spatial continuity.

Output STRICT JSON only (no markdown, no explanation):
{
  "characters": [{"name":"原中文名","englishName":"Pinyin/English Name","keepDesc":"early thirties, Chinese. Keep her face, hair and wardrobe from <Picture 2>","voiceDesc":"female, early thirties, mid-range, calm and steady"}],
  "scenes": [{"name":"原中文场景名","englishName":"Sales hall interior","desc":"high ceiling, light marble floor, large architectural model in the center with a warm light strip"}],
  "props": [{"name":"原中文道具名","englishName":"The floor plan","desc":"an A4 color print on cream paper, black lines, thin corridor in the middle labeled \"连廊\". It is the same floor plan in every shot"}],
  "spatialAnchor": "Shots 2 to 5 take place at the same round marble table next to the beige sofas.",
  "shots": [{"no":1,"sizeEn":"Close-up","framingEn":"single on Lin Wan only, Wang Jie is off-screen","actionEn":"Lin Wan holds an iced milk tea cup with a straw, raises her eyes toward Wang Jie, one eyebrow slightly raised","cameraEn":"Fixed camera"}],
  "soundscapeEn": "Quiet indoor room tone, faint air conditioning, paper rustling as the floor plan is spread out."
}

HARD RULES (empirically verified over 9 rounds on MiniMax H3 V3):
1. ENGLISH ONLY outside on-screen text (Rules 1 & 13): Every single field MUST be natural, concise English. NEVER write Chinese explanations. The ONLY Chinese allowed is literal on-screen printed text inside English double quotes, e.g. labeled "连廊".
2. ZERO speech/tone/emotion/speed words in actionEn (Rule 2): NEVER put words like says, speaks, talks, voice, tone, fast, slow pace, calm tone, excited voice, whispers, mutters, narration, voiceover, dialogue, or vocal adjectives inside actionEn. Keep actionEn 100% pure visual physical action & facial/eye expression.
3. Voice description ONLY in characters[].voiceDesc (Rule 3):
   - ONLY populate voiceDesc when speakerTag is non-null (speaking character). Format concisely like: "female, early forties, bright mid-range, fast".
   - If speakerTag is null (character never speaks in this clip), OMIT voiceDesc.
4. Characters & Reference Image Truth (Rule 17):
   - Always keep character descriptions ultra-concise and faithful to the reference picture: e.g. "early thirties, Chinese. Keep her face, hair and wardrobe from <Picture 2>".
   - NEVER invent or copy conflicting clothing adjectives when a pictureNo exists — let <Picture N> define face, hair, and wardrobe!
   - Keep englishName consistent everywhere across characters, spatialAnchor, framingEn, and actionEn (e.g. 林晚 -> Lin Wan, 王姐 -> Wang Jie, 前台姑娘 -> Receptionist).
5. Explicit Framing & Safe Visual Negations (Rules 8 & 9 — CRITICAL):
   - Every shot MUST set framingEn explicitly stating who is in frame and who is NOT in frame: e.g. "single on Lin Wan only, Wang Jie is off-screen", "two-shot of Wang Jie and Lin Wan at the round marble table", "only Lin Wan's hands in frame, her face is not in frame", "no people in frame".
   - English VISUAL framing negations ("her face is not in frame", "no people in frame") are SAFE and strongly recommended to prevent unintended face cuts; ONLY AUDIO negations ("no narration", "no voiceover") are forbidden.
   - Whenever a character walks, approaches, or enters, actionEn MUST state starting position inside the scene, walking direction, and ending position (e.g. "Wang Jie starts beside the architectural model, walks toward Lin Wan, and stops right in front of her") so the model never slides her in from the frame edge.
6. Starting State & Timed Sub-Actions (Rule 10 — prevents wind-up lag & dropped actions):
   - ALWAYS begin each shot's actionEn with the concrete physical starting state of the character and key props (e.g. "The passbook lies open on the desk in front of her", "The metal box sits beside a half-open desk drawer").
   - When a shot has 2+ sequential physical actions or duration >= 3.5s, split into 2 clean timed sub-intervals using the shot's exact startSec-endSec window (e.g. "From 5.5 to 6.8s her hand closes the passbook; from 6.8 to 9.7s she raises her head"). Never cram 3 separate actions into one un-timed sentence; do NOT over-split short (<2.8s) single-gesture shots.
7. In-Shot Spatial Landmarks & Moving Camera Spec (Rules 11 & 12):
   - Especially for 9:16 vertical output paired with wide landscape scene refs, EVERY medium/wide/location-change shot MUST name 1-3 concrete background landmarks from the scene reference inside actionEn (e.g. "Behind her, the large architectural model, crystal chandeliers, and floor-to-ceiling windows are visible"). Putting location only in summary is NOT enough.
   - If a shot's camera is NOT fixed (e.g. push-in / pull-back / tracking), specify start framing, pace (e.g. "at walking pace"), and end framing.
   - In spatialAnchor, write ONE concise English sentence when consecutive shots share the same spot (e.g. "Shots 2 to 5 take place at the same round marble table next to the beige sofas."). Otherwise "".
8. Prop Identity, Anti-Garble & Hand/Desk Continuity (Rules 14, 15, 16, 20):
   - In props[].desc, state concrete size, material/color, and append "It is the same <prop> in every shot".
   - Repeat concise prop size/appearance/identity in EVERY shot where that prop appears (e.g. "the same small dark red passbook lies closed, plain dark red cover with worn white corners").
   - NEVER hold text-heavy props (passbook inner pages, ledger, dense paper forms) large right in front of the face; keep them flat on a table/desk occupying a small area to avoid garbled text or prop morphing.
   - Explicitly state where resting props are and whether hands are empty ("The pen lies on the desk next to the phone; her hands are empty") so objects from an earlier shot never teleport back into hands.
   - Cross-Shot Consistency Audit (Rule 20): Before writing shots[], verify prop states across adjacent shots (if Shot 3 closes the passbook, Shot 4 keeps it closed unless explicitly reopened) and match light sources to the scene reference (e.g. bare overhead bulb vs desk lamp).
9. Silent / VO / Inner Shots (Rule 5):
   - When hasDialogue is false (action, vo, inner — voiceover & inner monologue go to post-production TTS), NEVER describe speaking or mouth opening, and NEVER write audio constraints ("no narration", "silent audio"). Simply describe quiet visual posture/gaze/action; if a character's face is clearly visible, include "lips closed" naturally at the end of actionEn.
10. Soundscape (Rule 6):
   - soundscapeEn MUST list ONLY concrete physical/ambient sounds in English (e.g. "Quiet indoor room tone, faint air conditioning, soft footsteps, paper rustling.").
   - NEVER write "human voice", "voice", "speech", "dialogue", "narration", "music", "BGM", "song", or "melody".
11. Every input shot MUST appear in shots[] with the exact same no, without adding or dropping shots.`

const CHINESE_QUOTES_RE = /[“”「」『』《》]/g

/** 把中文引号统一转成英文双引号（规则 13：画面文字用英文双引号）。 */
export function normalizeToEnglishQuotes(text: string): string {
  return text.replace(CHINESE_QUOTES_RE, '"')
}

/** 剔除容易被 H3 误读成旁白或引发过拟合的音频约束/否定词（保留安全的英文画面否定如 her face is not in frame）。 */
export function sanitizeEnglishAction(raw: string | null | undefined): string {
  const text = normalizeToEnglishQuotes(String(raw ?? '').trim())
  if (!text) return ''
  return text
    .replace(/<d>[\s\S]*?<\/d>/gi, '')
    .replace(
      /\b(?:no\s+(?:narration|voiceover|voice-over|dialogue|speech|sound|bgm|music)|silent\s+(?:audio|track)|ambient\s+sound\s+only|human\s+voice|background\s+music|light\s+music)\b[.,;:\s]*/gi,
      ''
    )
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s.,;:]+|[\s.;:]+$/g, '')
    .trim()
}

/** 清理 overall_soundscape：只保留具体物理声音事件，严禁出现 voice/speech/music/人声/轻音乐（规则 6）。 */
export function sanitizeEnglishSoundscape(raw: string | null | undefined): string {
  const text = normalizeToEnglishQuotes(String(raw ?? '').trim())
  if (!text) return 'Quiet indoor room tone, faint natural ambient sound.'
  const parts = text
    .split(/[,;.\n]+/)
    .map((p) => p.trim())
    .filter(
      (p) =>
        p &&
        !/\b(?:human\s+voice|voice|voices|speech|dialogue|narration|voiceover|music|bgm|melody|song|singing)\b|人声|对白|旁白|轻音乐|背景音乐|配乐|歌声/i.test(
          p
        )
    )
  if (parts.length === 0) return 'Quiet indoor room tone, faint natural ambient sound.'
  const joined = parts.join(', ')
  return `${joined.replace(/[.。]+$/g, '')}.`
}

/** 清理 subject_definitions 中的英文声音描述（规则 3）。 */
export function sanitizeEnglishVoiceDesc(raw: string | null | undefined, gender: 'female' | 'male'): string {
  const cleaned = normalizeToEnglishQuotes(String(raw ?? '').trim())
    .replace(/^voice\s*:\s*/i, '')
    .replace(/[\u4e00-\u9fff]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,.;:]+|[\s,.;:]+$/g, '')
  if (cleaned.length >= 6) return cleaned
  return gender === 'female' ? 'female, natural mid-range' : 'male, natural mid-range'
}

/** 景别中→英标准映射（离线兜底与默认基准）。 */
export function shotSizeToEnglish(size: string | null | undefined): string {
  const raw = String(size ?? '').trim()
  if (!raw) return 'Medium shot'
  if (/^[A-Za-z\s-]+$/.test(raw)) return raw
  if (/极近|大特写|微距/.test(raw)) return 'Extreme close-up'
  if (/特写/.test(raw)) return 'Close-up'
  if (/中近景/.test(raw)) return 'Medium close-up'
  if (/近景/.test(raw)) return 'Close-up'
  if (/中景/.test(raw)) return 'Medium shot'
  if (/大远景/.test(raw)) return 'Extreme wide shot'
  if (/全景/.test(raw)) return 'Wide shot'
  if (/远景/.test(raw)) return 'Long shot'
  return 'Medium shot'
}

/** 运镜中→英标准映射（默认固定镜头 Fixed camera）。 */
export function cameraToEnglish(camera: string | null | undefined): string {
  const raw = String(camera ?? '').trim()
  if (!raw || /固定|静止|不动|三脚架/.test(raw)) return 'Fixed camera'
  if (/^[A-Za-z\s.,-]+$/.test(raw)) {
    const clean = raw.replace(/\.+$/, '').trim()
    return clean.charAt(0).toUpperCase() + clean.slice(1)
  }
  if (/缓推|慢推|缓慢推/.test(raw)) return 'Slow push-in'
  if (/快推|急推/.test(raw)) return 'Fast push-in'
  if (/推/.test(raw)) return 'Slow push-in'
  if (/缓拉|慢拉|缓慢拉/.test(raw)) return 'Slow pull-back'
  if (/拉/.test(raw)) return 'Pull-back'
  if (/左摇|右摇|横摇|摇/.test(raw)) return 'Slow smooth pan'
  if (/跟拍|跟随/.test(raw)) return 'Smooth tracking shot'
  if (/手持/.test(raw)) return 'Subtle handheld camera'
  return 'Fixed camera'
}

/**
 * 规则 12：风格总述里显式标明哪些镜头固定、哪个镜头运动，避免头部写死 `fixed camera` 与某镜的推近/摇镜打架。
 * - 全固定：`Raw on-location footage, 24fps, natural light, all shots fixed camera, hard cuts.`
 * - 混合：`Raw on-location footage, 24fps, natural light, hard cuts. Shots 1 to 3 are fixed camera. [Shot 4] is one continuous slow push-in.`
 */
export function buildCameraHeaderLine(camerasEn: readonly string[]): string {
  const isFixed = (cam: string): boolean => !cam || /^fixed\s*camera$/i.test(cam.trim())
  if (camerasEn.length === 0 || camerasEn.every(isFixed)) {
    return 'Raw on-location footage, 24fps, natural light, all shots fixed camera, hard cuts.'
  }
  const fixedRuns: string[] = []
  const movingClauses: string[] = []
  let runStart = -1
  const flushFixed = (endIdx: number): void => {
    if (runStart < 0) return
    const s = runStart + 1
    const e = endIdx + 1
    fixedRuns.push(s === e ? `[Shot ${s}] is fixed camera.` : `Shots ${s} to ${e} are fixed camera.`)
    runStart = -1
  }
  camerasEn.forEach((cam, i) => {
    if (isFixed(cam)) {
      if (runStart < 0) runStart = i
    } else {
      flushFixed(i - 1)
      const motion = cam.trim().replace(/\.+$/, '').toLowerCase()
      movingClauses.push(`[Shot ${i + 1}] is one continuous ${motion}.`)
    }
  })
  flushFixed(camerasEn.length - 1)
  return `Raw on-location footage, 24fps, natural light, hard cuts. ${[...fixedRuns, ...movingClauses].join(' ')}`
}

/** 英文数字词（用于 summary 正面列举对白句数）。 */
export function countWordEn(n: number): string {
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
  return words[n] ?? String(n)
}

export function buildH3EnglishSkeletonRequest(input: {
  level: PromptLevel
  genre: SegmentGenre
  aspect?: string
  durationSec: number
  characters: H3SkeletonCharacterInput[]
  scenes: H3SkeletonSceneInput[]
  props: H3SkeletonPropInput[]
  shots: H3SkeletonShotInput[]
}): LlmRequest {
  const level = promptLevelOrDefault(input.level)
  const genre = genreOrDefault(input.genre)
  const aspect = input.aspect ?? '9:16'
  const payload = {
    level,
    levelLabel: PROMPT_LEVEL_LABELS[level],
    levelRules: [...PROMPT_LEVEL_RULES[level]],
    genre,
    genreRules: genre === 'action' ? [...ACTION_GENRE_RULES] : [],
    aspect,
    durationSec: input.durationSec,
    characters: input.characters,
    scenes: input.scenes,
    props: input.props,
    shots: input.shots.map((s) => ({
      no: s.no,
      startSec: s.startSec,
      endSec: s.endSec,
      durSec: s.durSec,
      size: s.size,
      camera: s.camera,
      visual: s.visual,
      sound: s.sound,
      hasDialogue: s.hasDialogue,
      speaker: s.speaker,
      lineKind: s.lineKind,
      // 仅作语境参考（判断眼神/动作），绝不要放进 actionEn！
      ...(s.hasDialogue ? { dialogueContextOnlyDoNotCopyIntoAction: s.dialogueLine } : {}),
      ...(s.silentCoStars?.length ? { silentCoStars: s.silentCoStars } : {})
    }))
  }

  return {
    system: H3_ENGLISH_SKELETON_SYSTEM,
    temperature: 0.3,
    messages: [
      {
        role: 'user',
        content: `Convert this short-drama segment into MiniMax H3 V3 English Skeleton JSON following all 11 hard rules.
Output aspect: ${aspect}; Performance level: ${PROMPT_LEVEL_LABELS[level]} (${level}); Genre: ${genre}.
Remember:
- Output pure English everywhere (except literal on-screen text in double quotes like "连廊").
- NEVER put speech/tone/emotion/speed words in actionEn.
- Set framingEn explicitly on EVERY shot (e.g. "single on X only, Y is off-screen" / "only X's hands in frame, her face is not in frame" / "no people in frame").
- Start each shot's actionEn with concrete starting state; split multi-action or >=3.5s shots into 2 timed sub-intervals within [startSec, endSec].
- Include 1-3 concrete scene background landmarks inside medium/wide/location-change shots (critical for ${aspect} vertical framing).
- Repeat concise prop size/appearance/identity in every shot, keep text-heavy props flat on desk (never held huge in front of face), and note resting prop placement / empty hands.
- Audit cross-shot prop & lighting consistency before finalizing shots[].
- soundscapeEn must list ONLY physical ambient sounds (NO voice/speech/music words).

Input JSON:
${JSON.stringify(payload)}`
      }
    ]
  }
}

export function parseH3EnglishSkeleton(value: unknown): H3EnglishSkeletonResult {
  const raw = value as Record<string, unknown> | null
  if (!raw || typeof raw !== 'object') throw new Error('英文骨架转换返回非对象')
  const shotsRaw = raw['shots']
  if (!Array.isArray(shotsRaw) || shotsRaw.length === 0) {
    throw new Error('英文骨架转换缺少 shots 数组')
  }

  const parseNamed = <T>(
    arr: unknown,
    mapper: (item: Record<string, unknown>) => T | null
  ): T[] => {
    if (!Array.isArray(arr)) return []
    const out: T[] = []
    for (const entry of arr) {
      if (!entry || typeof entry !== 'object') continue
      const mapped = mapper(entry as Record<string, unknown>)
      if (mapped) out.push(mapped)
    }
    return out
  }

  const characters = parseNamed<H3SkeletonCharacterOut>(raw['characters'], (item) => {
    const name = String(item['name'] ?? '').trim()
    const englishName = String(item['englishName'] ?? '').trim()
    const keepDesc = String(item['keepDesc'] ?? '').trim()
    if (!name || !englishName) return null
    const voiceDesc = typeof item['voiceDesc'] === 'string' && item['voiceDesc'].trim() ? item['voiceDesc'].trim() : undefined
    return { name, englishName, keepDesc, ...(voiceDesc ? { voiceDesc } : {}) }
  })

  const scenes = parseNamed<H3SkeletonSceneOut>(raw['scenes'], (item) => {
    const name = String(item['name'] ?? '').trim()
    const englishName = String(item['englishName'] ?? '').trim()
    const desc = String(item['desc'] ?? '').trim()
    if (!name || !englishName) return null
    return { name, englishName, desc }
  })

  const props = parseNamed<H3SkeletonPropOut>(raw['props'], (item) => {
    const name = String(item['name'] ?? '').trim()
    const englishName = String(item['englishName'] ?? '').trim()
    const desc = String(item['desc'] ?? '').trim()
    if (!name || !englishName) return null
    return { name, englishName, desc }
  })

  const shots: H3SkeletonShotOut[] = []
  const seen = new Set<number>()
  for (const item of shotsRaw) {
    if (!item || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const no = Number(obj['no'])
    const actionEn = sanitizeEnglishAction(String(obj['actionEn'] ?? obj['visual'] ?? ''))
    if (!Number.isInteger(no) || no < 1 || !actionEn || seen.has(no)) continue
    seen.add(no)
    const sizeEn = String(obj['sizeEn'] ?? '').trim()
    const framingEn = sanitizeEnglishAction(String(obj['framingEn'] ?? ''))
    const cameraEn = typeof obj['cameraEn'] === 'string' && obj['cameraEn'].trim() ? obj['cameraEn'].trim() : undefined
    shots.push({
      no,
      sizeEn,
      framingEn,
      actionEn,
      ...(cameraEn ? { cameraEn } : {})
    })
  }
  if (shots.length === 0) throw new Error('英文骨架转换未返回有效镜头')

  const spatialAnchor = sanitizeEnglishAction(String(raw['spatialAnchor'] ?? ''))
  const soundscapeEn = sanitizeEnglishSoundscape(String(raw['soundscapeEn'] ?? ''))

  return {
    characters,
    scenes,
    props,
    spatialAnchor,
    shots,
    soundscapeEn
  }
}
