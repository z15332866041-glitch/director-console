import JSZip from 'jszip'
import { appError } from '@dc/contracts'

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

export async function extractDocxText(buf: Buffer): Promise<string> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(buf)
  } catch {
    throw appError('validate', 'VALIDATION', 'docx 文件损坏或不是有效的 Word 文档')
  }
  const file = zip.file('word/document.xml')
  if (!file) throw appError('validate', 'VALIDATION', 'docx 缺少 word/document.xml')
  const xml = await file.async('string')
  const withBreaks = xml
    .replace(/<w:p[\s>]/g, '\n<w:p ')
    .replace(/<w:tab\s*\/>/g, '\t')
    .replace(/<w:br\s*\/>/g, '\n')
  const text = decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, ''))
  const normalized = text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!normalized) throw appError('validate', 'VALIDATION', 'docx 中没有可提取的文字')
  return normalized
}

export async function extractPdfText(buf: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import('unpdf')
  try {
    const proxy = await getDocumentProxy(new Uint8Array(buf))
    const result = await extractText(proxy, { mergePages: true })
    const text = String(result.text ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    if (!text) {
      throw appError(
        'validate',
        'VALIDATION',
        '该 PDF 没有文本层（可能是扫描件），请先 OCR 或导出为 docx/txt'
      )
    }
    return text
  } catch (e) {
    if (e && typeof e === 'object' && 'code' in e) throw e
    throw appError('validate', 'VALIDATION', `PDF 解析失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

export function extOf(filePath: string): string {
  const i = filePath.lastIndexOf('.')
  return i >= 0 ? filePath.slice(i).toLowerCase() : ''
}
