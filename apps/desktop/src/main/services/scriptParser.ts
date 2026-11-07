import { inflateRawSync } from 'node:zlib'
import { appError, ScriptStructuredSchema } from '@dc/contracts'
import type { Scene, ScriptStructured } from '@dc/contracts'

export interface DecodedText {
  text: string
  encoding: 'utf-8' | 'utf-16le' | 'utf-16be' | 'gbk'
}

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, '')
}

export function decodeText(buf: Buffer): DecodedText {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: stripBom(buf.subarray(3).toString('utf-8')), encoding: 'utf-8' }
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: stripBom(buf.subarray(2).toString('utf16le')), encoding: 'utf-16le' }
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.from(buf.subarray(2))
    swapped.swap16()
    return { text: stripBom(swapped.toString('utf16le')), encoding: 'utf-16be' }
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return { text, encoding: 'utf-8' }
  } catch {
    try {
      return { text: new TextDecoder('gbk').decode(buf), encoding: 'gbk' }
    } catch {
      throw appError('validate', 'VALIDATION', '无法识别文本编码（支持 UTF-8 / GBK / UTF-16）')
    }
  }
}

const HEADING = [
  /^#{1,6}\s+\S/,
  /^第[0-9〇零一二三四五六七八九十百千万两]+[场幕]/,
  /^(内景|外景)(\s|：|:|$)/,
  /^\d+[、.．]\s*(内景|外景)/,
  /^(INT|EXT)[.\s]/i
]

export function isSceneHeading(line: string): boolean {
  const t = line.trim()
  if (!t) return false
  return HEADING.some((re) => re.test(t))
}

/* ---------- 多集拆分（第一阶段：只识别，不改分镜/渲染） ---------- */

export interface EpisodeSection {
  /** 集号（第 3 集 / EP03 → 3） */
  no: number
  /** 集标题行（去掉 markdown # 前缀，整行保留） */
  title: string
  /** 该集正文：包含集标题行（拆分不丢内容） */
  text: string
}

const CN_DIGITS: Record<string, number> = {
  〇: 0,
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
}

const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 }

/** 中文数字（一、十二、二十三、一百零一）→ 整数；无法识别返回 null。 */
export function chineseNumberToInt(raw: string): number | null {
  const text = raw.trim()
  if (!text) return null
  if (/^[0-9]+$/.test(text)) return Number(text)
  let total = 0
  let current = 0
  for (const ch of text) {
    const digit = CN_DIGITS[ch]
    if (digit !== undefined) {
      current = digit
      continue
    }
    const unit = CN_UNITS[ch]
    if (unit !== undefined) {
      total += (current || 1) * unit
      current = 0
      continue
    }
    return null
  }
  return total + current
}

/**
 * 集标题识别：至少覆盖「第 1 集 / 第一集 / 第01集 / EP01 / 第 1 章」。
 * 行首（允许 markdown # 前缀）匹配；标记后必须是行尾/空白/常见分隔符，
 * 避免把正文里的「第1集里他……」误判成标题。
 */
const EPISODE_HEADING =
  /^(?:#{1,6}\s*)?(?:第\s*([0-9〇零一二三四五六七八九十百千万两]+)\s*[集章回]|EP(?:ISODE)?\s*0*(\d{1,4}))/i
const HEADING_BOUNDARY = /^$|^[\s:：·、.．\-—_|（(【[「『"'#]/

function parseEpisodeHeading(line: string): { no: number; title: string } | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  const m = EPISODE_HEADING.exec(trimmed)
  if (!m) return null
  const rest = trimmed.slice(m[0].length)
  if (!HEADING_BOUNDARY.test(rest)) return null
  const raw = m[1] ?? m[2]
  if (!raw) return null
  const no = chineseNumberToInt(raw)
  if (no === null || !Number.isInteger(no) || no < 1) return null
  return { no, title: trimmed.replace(/^#{1,6}\s*/, '') }
}

/**
 * 按集标题行切分剧本。
 * - 没有集标题 → 返回 []（调用方保持原来的单集导入）；
 * - 集标题行保留在 text 里；
 * - 只有标题没有正文的空集不产出；
 * - 第一个集标题前的开场白并入第 1 集，内容不丢；
 * - 重复集号合并到同一集，避免覆盖丢内容。
 */
export function detectEpisodeSections(raw: string): EpisodeSection[] {
  const text = stripBom(raw).replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  const drafts: { no: number; title: string; lines: string[] }[] = []
  const preamble: string[] = []
  let current: { no: number; title: string; lines: string[] } | null = null

  for (const line of lines) {
    const heading = parseEpisodeHeading(line)
    if (heading) {
      if (current) drafts.push(current)
      current = { no: heading.no, title: heading.title, lines: [line] }
    } else if (current) {
      current.lines.push(line)
    } else {
      preamble.push(line)
    }
  }
  if (current) drafts.push(current)

  const sections: EpisodeSection[] = []
  for (const draft of drafts) {
    // 去掉标题行后的正文为空 → 空集不创建
    const body = draft.lines.slice(1).join('\n').trim()
    if (!body) continue
    const section: EpisodeSection = {
      no: draft.no,
      title: draft.title,
      text: draft.lines.join('\n').trim()
    }
    const duplicate = sections.find((s) => s.no === section.no)
    if (duplicate) {
      duplicate.text = `${duplicate.text}\n\n${section.text}`
    } else {
      sections.push(section)
    }
  }

  const lead = preamble.join('\n').trim()
  if (lead && sections.length > 0) {
    sections[0]!.text = `${lead}\n\n${sections[0]!.text}`.trim()
  }
  return sections
}

export function parseScenes(raw: string): Scene[] {
  const text = stripBom(raw).replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  const drafts: { title: string; lines: string[] }[] = []
  const preamble: string[] = []
  let current: { title: string; lines: string[] } | null = null

  for (const line of lines) {
    if (isSceneHeading(line)) {
      if (current) drafts.push(current)
      current = { title: line.trim().replace(/^#{1,6}\s+/, ''), lines: [] }
    } else if (current) {
      current.lines.push(line)
    } else {
      preamble.push(line)
    }
  }
  if (current) drafts.push(current)

  const scenes = drafts.map((d, i) => ({
    index: i + 1,
    title: d.title,
    text: d.lines.join('\n').trim()
  }))

  if (scenes.length === 0) {
    return [{ index: 1, title: '全文', text: text.trim() }]
  }
  const lead = preamble.join('\n').trim()
  if (lead) {
    const first = scenes[0]
    if (first) first.text = `${lead}\n\n${first.text}`.trim()
  }
  return scenes
}

export function parseText(input: string): ScriptStructured {
  const normalized = stripBom(input).replace(/\r\n?/g, '\n').trim()
  if (!normalized.trim()) throw appError('validate', 'VALIDATION', '文件内容为空')
  const scenes = parseScenes(normalized)
  return ScriptStructuredSchema.parse({
    raw: normalized,
    scenes,
    stats: { chars: normalized.length, scenes: scenes.length }
  })
}

export function parseScript(buf: Buffer): { structured: ScriptStructured; encoding: DecodedText['encoding'] } {
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) {
    const structured = parseText(extractDocxText(buf))
    return { structured, encoding: 'utf-8' }
  }
  if (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50) {
    const structured = parseText(extractDocxText(buf))
    return { structured, encoding: 'utf-8' }
  }
  const decoded = decodeText(buf)
  return { structured: parseText(decoded.text), encoding: decoded.encoding }
}

/** 极简 docx 读取：ZIP 里取 word/document.xml，再把段落还原成行 */
export function extractDocxText(buf: Buffer): string {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) {
    throw appError('validate', 'VALIDATION', '不是有效的 docx（ZIP）文件')
  }
  const eocd = (() => {
    for (let i = buf.length - 22; i >= 0; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) return i
    }
    return -1
  })()
  if (eocd < 0) throw appError('validate', 'VALIDATION', 'docx 缺少目录结构')
  const count = buf.readUInt16LE(eocd + 10)
  let off = buf.readUInt32LE(eocd + 16)
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break
    const method = buf.readUInt16LE(off + 10)
    const compSize = buf.readUInt32LE(off + 20)
    const nameLen = buf.readUInt16LE(off + 28)
    const extraLen = buf.readUInt16LE(off + 30)
    const commentLen = buf.readUInt16LE(off + 32)
    const localOff = buf.readUInt32LE(off + 42)
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf-8')
    if (name === 'word/document.xml') {
      const lNameLen = buf.readUInt16LE(localOff + 26)
      const lExtraLen = buf.readUInt16LE(localOff + 28)
      const dataOff = localOff + 30 + lNameLen + lExtraLen
      const raw = buf.subarray(dataOff, dataOff + compSize)
      const xml = method === 0 ? raw.toString('utf-8') : inflateRawSync(raw).toString('utf-8')
      return xml
        .replace(/<w:tab\/>/g, '\t')
        .replace(/<w:br\/>/g, '\n')
        .replace(/<\/w:p>/g, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    }
    off += 46 + nameLen + extraLen + commentLen
  }
  throw appError('validate', 'VALIDATION', 'docx 里找不到 word/document.xml')
}
