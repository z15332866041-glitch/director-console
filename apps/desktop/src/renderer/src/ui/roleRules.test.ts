import { describe, expect, it } from 'vitest'
import { AUDIO_RULES, IMPORTANCE_LABEL, RULE_NPC, RULE_SAMPLE, RULE_THREE_PLUS, audioBudgetOf, suggestedSampleSec } from './roleRules'

describe('角色规则文案', () => {
  it('三条规则与手册一致：10s 或没有 / NPC 不参与 / 三人只给主角', () => {
    expect(RULE_SAMPLE).toContain('统一 10s')
    expect(RULE_SAMPLE).toContain('统一 10s')
    expect(RULE_SAMPLE).toContain('只有配角')
    expect(RULE_NPC).toContain('NPC')
    expect(RULE_NPC).toContain('不参与')
    expect(RULE_THREE_PLUS).toContain('三人及以上同框')
    expect(RULE_THREE_PLUS).toContain('只给主角 10s')
    expect(AUDIO_RULES).toHaveLength(3)
  })

  it('预算文案按重要度给不同答案', () => {
    expect(audioBudgetOf('lead')).toContain('10s')
    expect(audioBudgetOf('support')).toContain('单独 10s')
    expect(audioBudgetOf('npc')).toContain('不参与分配')
  })

  it('样本建议时长一律 10s', () => {
    expect(suggestedSampleSec('support')).toBe(10)
    expect(suggestedSampleSec('lead')).toBe(10)
    expect(suggestedSampleSec('npc')).toBe(10)
  })

  it('三档重要度都有中文标签', () => {
    expect(IMPORTANCE_LABEL).toEqual({ lead: '主角', support: '配角', npc: 'NPC' })
  })
})
