/**
 * 自学习优化的界面侧纯逻辑（无 DOM，可单测）：
 * - 开启后所有批量/全部入口必须禁用；
 * - 提示词页生成范围强制锁「指定段」；
 * - 只有单段任务成功完成才自动复盘。
 */

export type RenderScope = 'all' | 'page' | 'segment'

/** 批量生成类入口在自学习模式下一律禁用。 */
export function batchEntryDisabled(selfLearnEnabled: boolean): boolean {
  return selfLearnEnabled
}

/** 开启时无论之前选了什么范围，都收敛到「指定段」。 */
export function forcedRenderScope(selfLearnEnabled: boolean, current: RenderScope): RenderScope {
  return selfLearnEnabled ? 'segment' : current
}

/** 渲染前校验：开启时只允许指定段。 */
export function renderScopeAllowed(selfLearnEnabled: boolean, scope: RenderScope): boolean {
  return !selfLearnEnabled || scope === 'segment'
}

/** 复盘只对「单段任务、且确实处理成功」自动打开，避免批量模式下连弹。 */
export function shouldAutoReview(input: {
  enabled: boolean
  queuedCount: number
  processed: number
}): boolean {
  return input.enabled && input.queuedCount === 1 && input.processed === 1
}

/** 打开复盘前的提示词检查：没有提示词时不该调 VLM。 */
export function canReviewSegment(input: { enabled: boolean; file: string | null; prompt: string }): boolean {
  return input.enabled && Boolean(input.file) && Boolean(input.prompt.trim())
}
