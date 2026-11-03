import JSZip from 'jszip'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { extractDocxText, extractPdfText, extOf } from './scriptExtract'

async function makeDocx(texts: string[]): Promise<Buffer> {
  const zip = new JSZip()
  const paras = texts.map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('')
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document><w:body>${paras}</w:body></w:document>`)
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('script extract', () => {
  it('extracts docx paragraphs', async () => {
    const buf = await makeDocx(['第1场 客厅', '小明：走。'])
    const text = await extractDocxText(buf)
    expect(text).toContain('第1场 客厅')
    expect(text).toContain('小明：走。')
  })

  it('rejects bad docx', async () => {
    await expect(extractDocxText(Buffer.from('not zip'))).rejects.toThrowError(/损坏/)
  })

  it('extracts pdf text', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([400, 300])
    const font = await doc.embedFont(StandardFonts.Helvetica)
    page.drawText('Script PDF', { x: 40, y: 200, size: 18, font })
    const buf = Buffer.from(await doc.save())
    expect(await extractPdfText(buf)).toContain('Script PDF')
  })

  it('rejects blank pdf text layer', async () => {
    const doc = await PDFDocument.create()
    doc.addPage([100, 100])
    const buf = Buffer.from(await doc.save())
    await expect(extractPdfText(buf)).rejects.toThrowError(/没有文本层/)
  })

  it('reads extension', () => {
    expect(extOf('a/b.DOCX')).toBe('.docx')
    expect(extOf('noext')).toBe('')
  })
})
