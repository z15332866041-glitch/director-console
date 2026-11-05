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

  it('falls back to template guidance and a safe Chinese face when appearance is empty', () => {
    const prompt = buildCharacterViewPrompt({ name: '小红', variant: 'sheet' })
    expect(prompt).toContain('上半')
    expect(prompt).toContain('下半')
    expect(prompt).toContain('没有参考图时')
    expect(prompt).toContain('角色外形：中国人，东亚面孔')
  })

  it('asks NPC without appearance to stay visually distinct from other NPC', () => {
    const prompt = buildCharacterViewPrompt({ name: '保安', variant: 'sheet', importance: 'npc' })
    expect(prompt).toContain('群众角色')
    expect(prompt).toContain('与其他 NPC 明显区分')
    expect(prompt).toContain('不要共用同一张脸')
    expect(prompt).toContain('中国人，东亚面孔')
  })

  it('puts the story setting at the very front of the prompt', () => {
    const prompt = buildCharacterViewPrompt({
      name: '小明',
      variant: 'sheet',
      importance: 'lead',
      appearance: '28 岁男性，方脸，短寸头',
      setting: { era: '1990年代', country: '中国', region: '北方小城', note: '市井现实' },
      hasReferences: false
    })
    expect(prompt.startsWith('故事设定：1990年代 · 中国 · 北方小城。')).toBe(true)
    expect(prompt).toContain('中国人，东亚面孔')
    expect(prompt).toContain('服装、发型、道具必须符合1990年代·北方小城的年代与地域特征')
    expect(prompt).toContain('严格保持该族裔')
  })

  it('adds a country constraint to a hand-edited appearance that lacks ethnicity', () => {
    const prompt = buildCharacterViewPrompt({
      name: '保安',
      variant: 'sheet',
      importance: 'npc',
      appearance: '40 岁男性，圆脸，短寸头，蓝色保安制服',
      setting: { era: '1990年代', country: '中国', region: '北方小城' }
    })
    expect(prompt).toContain('角色外形：40 岁男性，圆脸，短寸头，蓝色保安制服（族裔/国家：中国人，东亚面孔）')
  })

  it('defaults to contemporary China when no setting exists (old projects)', () => {
    const prompt = buildCharacterViewPrompt({
      name: '保安',
      variant: 'sheet',
      importance: 'npc',
      appearance: '50 岁男性，圆脸，秃顶，旧蓝制服'
    })
    expect(prompt.startsWith('故事设定：当代 · 中国。')).toBe(true)
    expect(prompt).toContain('中国人，东亚面孔')
    expect(prompt).toContain('严格保持该族裔')
  })
})
