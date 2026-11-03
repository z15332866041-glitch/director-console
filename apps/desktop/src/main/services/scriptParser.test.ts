import { describe, expect, it } from 'vitest'
import { decodeText, isSceneHeading, parseScenes, parseScript } from './scriptParser'

describe('script parser', () => {
  it('detects headings', () => {
    expect(isSceneHeading('第1场 客厅')).toBe(true)
    expect(isSceneHeading('## 第二场')).toBe(true)
    expect(isSceneHeading('内景 咖啡馆 日')).toBe(true)
    expect(isSceneHeading('他走进房间')).toBe(false)
  })

  it('splits scenes and keeps preamble', () => {
    const text = '人物表：小明\n第1场 客厅\n小明：走。\n第2场 街道\n（空镜）'
    const scenes = parseScenes(text)
    expect(scenes).toHaveLength(2)
    expect(scenes[0]?.title).toBe('第1场 客厅')
    expect(scenes[0]?.text).toContain('人物表')
    expect(scenes[1]?.title).toBe('第2场 街道')
  })

  it('falls back to a single scene', () => {
    const scenes = parseScenes('只有一段正文。')
    expect(scenes).toEqual([{ index: 1, title: '全文', text: '只有一段正文。' }])
  })

  it('decodes utf-8 and gbk', () => {
    expect(decodeText(Buffer.from('你好', 'utf-8')).encoding).toBe('utf-8')
    const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3])
    const d = decodeText(gbk)
    expect(d.encoding).toBe('gbk')
    expect(d.text).toBe('你好')
  })

  it('rejects empty script', () => {
    expect(() => parseScript(Buffer.from('   '))).toThrowError(/为空/)
  })

  it('counts stats', () => {
    const r = parseScript(Buffer.from('第1场\n台词'))
    expect(r.structured.stats.scenes).toBe(1)
    expect(r.structured.stats.chars).toBeGreaterThan(0)
  })
})
