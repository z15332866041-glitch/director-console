/**
 * 角色重要度与音频预算规则的唯一文案来源。
 * 角色库 / 音色 / 首页都从这里取，避免三处各写一套、与《用户手册》第 6 节及
 * packages/core/audioRefs.ts 的实现对不上。
 *
 * 与实现对齐的三条：
 * 1. 音色统一 10s：要么 10s，要么没有（不再使用 5s）。
 * 2. 只有主角 → 主角 10s；只有配角 → 配角 10s；主角+配角同段 → 只给主角 10s。
 * 3. NPC 不参与音色分配；三人及以上同框只给主角 10s。
 */

export type Importance = 'lead' | 'support' | 'npc'

export const IMPORTANCE_LABEL: Record<Importance, string> = {
  lead: '主角',
  support: '配角',
  npc: 'NPC'
}

export const IMPORTANCE_OPTIONS: Importance[] = ['lead', 'support', 'npc']

export const RULE_SAMPLE = '音色统一 10s：只有主角给主角，只有配角给配角，主角+配角同段只给主角。'
export const RULE_NPC = 'NPC 不参与音色分配。'
export const RULE_THREE_PLUS = '三人及以上同框只给主角 10s。'

export const AUDIO_RULES: string[] = [RULE_SAMPLE, RULE_NPC, RULE_THREE_PLUS]

/** 角色库下拉里该重要度对应的音频预算，直接回答“这个角色占多少秒”。 */
export function audioBudgetOf(importance: Importance): string {
  if (importance === 'lead') return '10s（与配角同段时优先）'
  if (importance === 'support') return '单独 10s；有主角同段不分配'
  return '不参与分配'
}

/** 音色样本的建议时长（用于“上传音色”面板的默认值与提示）。 */
export function suggestedSampleSec(_importance: Importance): number {
  return 10
}
