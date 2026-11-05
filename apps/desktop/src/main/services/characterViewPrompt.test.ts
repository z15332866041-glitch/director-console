import { describe, expect, it } from 'vitest'
import { CHARACTER_VIEW_TEMPLATES, buildCharacterViewPrompt } from './characterViewPrompt'

describe('characterViewPrompt', () => {
  it('describes the three-view sheet with pose, background and no text', () => {
    const tpl = CHARACTER_VIEW_TEMPLATES.turnaround
    for (const keyword of ['三视图', '正面', '左侧面', '背面', '全身', '白底', '服装', '发型', '不含任何文字']) {
      expect(tpl).toContain(keyword)
    }
  })

  it('describes the portrait close-up with a neutral face and white background', () => {
    const tpl = CHARACTER_VIEW_TEMPLATES.portrait
    for (const keyword of ['面部特写', '正脸', '中性表情', '五官', '白底', '不含任何文字']) {
      expect(tpl).toContain(keyword)
    }
  })

  it('builds a prompt carrying character identity and reference guidance', () => {
    const prompt = buildCharacterViewPrompt({
      name: '小明',
      variant: 'turnaround',
      aliases: ['明明'],
      importance: 'lead',
      hasReferences: true
    })
    expect(prompt).toContain('小明')
    expect(prompt).toContain('明明')
    expect(prompt).toContain('主角')
    expect(prompt).toContain('保持面部特征、发型、服装与体型与参考图一致')
    expect(prompt).not.toContain('没有参考图时')
  })

  it('switches the guidance when there are no references', () => {
    const prompt = buildCharacterViewPrompt({ name: '小红', variant: 'portrait' })
    expect(prompt).toContain('面部特写')
    expect(prompt).toContain('没有参考图时')
  })
})
