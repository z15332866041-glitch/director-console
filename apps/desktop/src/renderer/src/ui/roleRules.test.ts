import { describe, expect, it } from 'vitest'
import { AUDIO_RULES, IMPORTANCE_LABEL, RULE_NPC, RULE_SAMPLE, RULE_THREE_PLUS, audioBudgetOf, suggestedSampleSec } from './roleRules'

describe('角色规则文案', () => {
  it('三条规则与手册一致：主角 10s / 配角 5s / NPC 不占 / 三人同框只保主角', () => {
    expect(RULE_SAMPLE).toContain('主角 10s')
    expect(RULE_SAMPLE).toContain('配角 5s')
    expect(RULE_SAMPLE).toContain('单人镜头')
    expect(RULE_NPC).toContain('NPC')
    expect(RULE_NPC).toContain('不占')
    expect(RULE_NPC).toContain('单人镜头')
    expect(RULE_THREE_PLUS).toContain('三人及以上同框')
    expect(RULE_THREE_PLUS).toContain('只保主角 10s')
    expect(AUDIO_RULES).toHaveLength(3)
  })

  it('预算文案按重要度给不同答案', () => {
    expect(audioBudgetOf('lead')).toBe('10s')
    expect(audioBudgetOf('support')).toBe('5s')
    expect(audioBudgetOf('npc')).toContain('多人群像不占')
  })

  it('样本建议时长：配角 5s，其余 10s', () => {
    expect(suggestedSampleSec('support')).toBe(5)
    expect(suggestedSampleSec('lead')).toBe(10)
    expect(suggestedSampleSec('npc')).toBe(10)
  })

  it('三档重要度都有中文标签', () => {
    expect(IMPORTANCE_LABEL).toEqual({ lead: '主角', support: '配角', npc: 'NPC' })
  })
})
