import { describe, it } from 'vitest'
import { buildCharacterViewPrompt } from './characterViewPrompt'
describe('dump', () => {
  it('prints prompt', () => {
    const p = buildCharacterViewPrompt({
      name: '保安',
      variant: 'sheet',
      importance: 'npc',
      appearance: '五十多岁中国男性，方脸，花白短发，深蓝保安制服',
      setting: { era: '当代', country: '中国', region: '北方小城' },
      hasReferences: true
    })
    console.log('PROMPT>>>', p)
  })
})
