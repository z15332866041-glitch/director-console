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
  const decoded = decodeText(buf)
  return { structured: parseText(decoded.text), encoding: decoded.encoding }
}
