/**
 * 角色重要度与音频预算规则的唯一文案来源。
 * 角色库 / 音色 / 首页都从这里取，避免三处各写一套、与《用户手册》第 6 节及
 * packages/core/audioRefs.ts 的实现对不上。
 *
 * 与实现对齐的三条：
 * 1. 主角 10s、配角 5s；单人镜头用 10s。
 * 2. 多人群像里 NPC 默认不占音频预算（单人镜头仍会分配）。
 * 3. 三人及以上同框只保主角 10s，配角与 NPC 都不分配。
 */

export type Importance = 'lead' | 'support' | 'npc'

export const IMPORTANCE_LABEL: Record<Importance, string> = {
  lead: '主角',
  support: '配角',
  npc: 'NPC'
}

export const IMPORTANCE_OPTIONS: Importance[] = ['lead', 'support', 'npc']

export const RULE_SAMPLE = '主角 10s、配角 5s；单人镜头用 10s。'
export const RULE_NPC = '多人群像里 NPC 不占音频预算，单人镜头仍会分配。'
export const RULE_THREE_PLUS = '三人及以上同框只保主角 10s，配角与 NPC 不分配（避免全员 5s 崩音色）。'

export const AUDIO_RULES: string[] = [RULE_SAMPLE, RULE_NPC, RULE_THREE_PLUS]

/** 角色库下拉里该重要度对应的音频预算，直接回答“这个角色占多少秒”。 */
export function audioBudgetOf(importance: Importance): string {
  if (importance === 'lead') return '10s'
  if (importance === 'support') return '5s'
  return '多人群像不占（单人镜头 10s）'
}

/** 音色样本的建议时长（用于“上传音色”面板的默认值与提示）。 */
export function suggestedSampleSec(importance: Importance): number {
  return importance === 'support' ? 5 : 10
}
