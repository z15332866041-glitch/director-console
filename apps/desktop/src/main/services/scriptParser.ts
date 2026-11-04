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
