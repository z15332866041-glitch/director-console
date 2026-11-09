/**
 * 弹窗键盘逻辑（纯函数，方便单测）：
 * - 只有 Esc 关闭；输入字符、中文输入法组合、方向键、空格一律不关闭；
 * - Tab 只在首/尾做焦点循环，其余交给浏览器。
 *
 * 之前 Modal 的 keydown effect 依赖 onClose，父级每次渲染都传新函数 →
 * effect 每次重跑，重跑时先把焦点还给「打开弹窗的按钮」，再 focus 第一个按钮，
 * 于是输入一个字焦点就跳到「关闭」，输入法选词按空格等于点了关闭。
 */
export type ModalKeyAction = 'close' | 'trap-next' | 'trap-prev' | 'none'

export function modalKeyAction(input: {
  key: string
  shiftKey?: boolean
  isComposing?: boolean
  atFirst?: boolean
  atLast?: boolean
  focusableCount: number
}): ModalKeyAction {
  // 中文输入法组合中：Esc 只取消候选，不关弹窗；其余按键更不应关闭
  if (input.isComposing) return 'none'
  if (input.key === 'Escape') return 'close'
  if (input.key !== 'Tab') return 'none'
  if (input.focusableCount <= 0) return 'none'
  if (input.shiftKey && input.atFirst) return 'trap-prev'
  if (!input.shiftKey && input.atLast) return 'trap-next'
  return 'none'
}

/** 焦点循环的目标下标；count <= 0 返回 -1。 */
export function nextFocusIndex(active: number, count: number, shift: boolean): number {
  if (count <= 0) return -1
  if (active < 0) return shift ? count - 1 : 0
  return shift ? (active - 1 + count) % count : (active + 1) % count
}
