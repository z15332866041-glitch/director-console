import { describe, expect, it } from 'vitest'
import {
  CHARACTER_SHEET_RATIO,
  CHARACTER_SHEET_SIZE,
  CHARACTER_VIEW_TEMPLATES,
  buildCharacterViewPrompt
} from './characterViewPrompt'

describe('characterViewPrompt', () => {
  it('describes one vertical sheet split in half: top face close-up, bottom three views', () => {
    const tpl = CHARACTER_VIEW_TEMPLATES.sheet
    for (const keyword of [
      '竖版 2:3',
      '中间 1/2',
      '水平分开',
      '上半',
      '面部大特写',
      '正脸',
      '中性表情',
      '五官',
      '下半',
      '正面',
      '侧面',
      '背面',
      '三视图',
      '全身',
      '等距排列',
      '白底',
      '不含任何文字',
      '水印',
      '边框'
    ]) {
      expect(tpl).toContain(keyword)
    }
  })

  it('requires the two halves to be the same person', () => {
    const tpl = CHARACTER_VIEW_TEMPLATES.sheet
    for (const keyword of ['同一个人', '年龄', '发型', '发色', '脸型', '服装', '一致']) {
      expect(tpl).toContain(keyword)
    }
  })

  it('sends a 1024x1536 size with a 2:3 ratio fallback', () => {
    expect(CHARACTER_SHEET_SIZE).toBe('1024x1536')
    expect(CHARACTER_SHEET_RATIO).toBe('2:3')
  })

  it('builds a prompt carrying character identity, appearance and reference guidance', () => {
    const prompt = buildCharacterViewPrompt({
      name: '小明',
      variant: 'sheet',
      aliases: ['明明'],
      importance: 'lead',
      appearance: '28 岁男性，方脸，短寸头，黑色头发，身材高大，深灰夹克',
      hasReferences: true
    })
    expect(prompt).toContain('小明')
    expect(prompt).toContain('明明')
    expect(prompt).toContain('主角')
    expect(prompt).toContain('角色外形：28 岁男性，方脸')
    expect(prompt).toContain('保持面部特征、发型、服装与体型与参考图一致')
    expect(prompt).not.toContain('没有参考图时')
  })

  it('falls back to template guidance when appearance is empty', () => {
    const prompt = buildCharacterViewPrompt({ name: '小红', variant: 'sheet' })
    expect(prompt).toContain('上半')
    expect(prompt).toContain('下半')
    expect(prompt).toContain('没有参考图时')
    expect(prompt).not.toContain('角色外形：')
  })

  it('asks NPC without appearance to stay visually distinct from other NPC', () => {
    const prompt = buildCharacterViewPrompt({ name: '保安', variant: 'sheet', importance: 'npc' })
    expect(prompt).toContain('群众角色')
    expect(prompt).toContain('与其他 NPC 明显区分')
    expect(prompt).toContain('不要共用同一张脸')
  })
})
